import express from "express";
import cors from "cors";
import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason
} from "@whiskeysockets/baileys";
import QRCode from "qrcode";
import pino from "pino";
import fs from "node:fs";
import path from "node:path";

const app = express();

const PORT = Number(process.env.SERVER_PORT || process.env.PORT || 3000);
const API_KEY = process.env.PANEL_API_KEY;
const ORIGIN = process.env.PANEL_ORIGIN;

if (!API_KEY) {
  throw new Error("PANEL_API_KEY belum diset!");
}

app.use(cors({
  origin: ORIGIN || false,
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type", "x-panel-key"]
}));

app.use(express.json({ limit: "10kb" }));

app.use("/api", (req, res, next) => {
  if (req.headers["x-panel-key"] !== API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
});

const sessionPath = path.join(process.cwd(), "session");

let sock = null;
let status = "disconnected";
let qrData = null;
let connecting = false;
let lastError = null;

async function startWhatsApp() {
  if (connecting || status === "connected") return;

  connecting = true;
  status = "connecting";
  lastError = null;

  try {
    const { state, saveCreds } =
      await useMultiFileAuthState(sessionPath);

    sock = makeWASocket({
      auth: state,
      logger: pino({ level: "silent" }),
      printQRInTerminal: false,
      browser: ["VILLAIN PANEL", "Chrome", "1.0.0"]
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (update) => {
      const { connection, qr, lastDisconnect } = update;

      if (qr) {
        qrData = await QRCode.toDataURL(qr);
        status = "waiting_qr";
      }

      if (connection === "open") {
        status = "connected";
        connecting = false;
        qrData = null;
      }

      if (connection === "close") {
        const code =
          lastDisconnect?.error?.output?.statusCode;

        sock = null;
        connecting = false;
        qrData = null;

        if (code === DisconnectReason.loggedOut) {
          status = "disconnected";
        } else if (code === 515) {
          status = "reconnecting";
          setTimeout(() => startWhatsApp(), 1500);
        } else {
          status = "disconnected";
        }
      }
    });

    return true;
  } catch (error) {
    connecting = false;
    status = "error";
    lastError = error.message;
    throw error;
  }
}

app.get("/", (req, res) => {
  res.send("VILLAIN PANEL API is running.");
});

app.get("/api/status", (req, res) => {
  res.json({
    status,
    connecting,
    lastError
  });
});

app.post("/api/connect/qr", async (req, res) => {
  try {
    if (status === "connected") {
      return res.json({ status });
    }

    if (!sock && !connecting) {
      await startWhatsApp();
    }

    res.json({
      success: true,
      status,
      message: "QR sedang disiapkan"
    });
  } catch {
    res.status(500).json({
      error: "Gagal memulai koneksi"
    });
  }
});

app.get("/api/qr", (req, res) => {
  if (!qrData) {
    return res.status(404).json({
      error: "QR belum tersedia",
      status
    });
  }

  res.json({ qr: qrData });
});

app.post("/api/connect/pair", async (req, res) => {
  const phone = String(req.body.phone || "").replace(/\D/g, "");

  if (phone.length < 8 || phone.length > 15) {
    return res.status(400).json({
      error: "Nomor tidak valid"
    });
  }

  try {
    if (!sock && !connecting) {
      await startWhatsApp();
    }

    if (!sock || status === "connected") {
      return res.status(409).json({
        error: "Socket belum siap atau sudah terhubung"
      });
    }

    const code = await sock.requestPairingCode(phone);

    res.json({
      success: true,
      code
    });
  } catch {
    res.status(500).json({
      error: "Gagal membuat pairing code"
    });
  }
});

app.post("/api/logout", async (req, res) => {
  try {
    if (sock) {
      const oldSock = sock;
      sock = null;
      await oldSock.logout();
    }

    connecting = false;
    status = "disconnected";
    qrData = null;

    fs.rmSync(sessionPath, {
      recursive: true,
      force: true
    });

    res.json({ success: true });
  } catch {
    res.status(500).json({
      error: "Logout gagal"
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VILLAIN PANEL berjalan di port " + PORT);
});
