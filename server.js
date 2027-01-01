
const express = require("express");
const cors = require("cors");
const makeWASocket = require("@whiskeysockets/baileys").default;
const {
  useMultiFileAuthState,
  DisconnectReason
} = require("@whiskeysockets/baileys");
const QRCode = require("qrcode");
const P = require("pino");
const fs = require("fs");
const path = require("path");

const app = express();
const PORT = process.env.PORT || process.env.SERVER_PORT || 3000;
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

// API protection
app.use("/api", (req, res, next) => {
  if (req.headers["x-panel-key"] !== API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
});

let sock = null;
let qrData = null;
let status = "disconnected";
let connecting = false;
let lastError = null;

const sessionPath = path.join(__dirname, "session");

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
      logger: P({ level: "silent" }),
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
        qrData = null;
        connecting = false;
        lastError = null;
      }

      if (connection === "close") {
        connecting = false;
        sock = null;

        const code = lastDisconnect?.error?.output?.statusCode;

        if (code === DisconnectReason.loggedOut) {
          status = "disconnected";
          qrData = null;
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

// Status
app.get("/api/status", (req, res) => {
  res.json({
    status,
    connecting,
    lastError
  });
});

// Connect with QR
app.post("/api/connect/qr", async (req, res) => {
  try {
    if (status === "connected") {
      return res.json({ success: true, status });
    }

    if (!sock && !connecting) {
      await startWhatsApp();
    }

    res.json({
      success: true,
      status,
      message: "Tunggu QR dibuat, periksa GET /api/qr"
    });
  } catch (error) {
    res.status(500).json({ error: "Gagal memulai koneksi" });
  }
});

// Get QR
app.get("/api/qr", (req, res) => {
  if (!qrData) {
    return res.status(404).json({
      error: "QR belum tersedia",
      status
    });
  }

  res.json({ qr: qrData });
});

// Pairing code
app.post("/api/connect/pair", async (req, res) => {
  const phone = String(req.body.phone || "").replace(/\D/g, "");

  if (!phone || phone.length < 8 || phone.length > 15) {
    return res.status(400).json({
      error: "Nomor telepon tidak valid"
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
  } catch (error) {
    res.status(500).json({
      error: "Gagal membuat pairing code"
    });
  }
});

// Logout
app.post("/api/logout", async (req, res) => {
  try {
    if (sock) {
      sock.end(undefined);
      sock = null;
    }

    connecting = false;
    status = "disconnected";
    qrData = null;

    fs.rmSync(sessionPath, {
      recursive: true,
      force: true
    });

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({
      error: "Logout gagal"
    });
  }
});

app.get("/", (req, res) => {
  res.send("VILLAIN PANEL API is running.");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VILLAIN PANEL berjalan di port " + PORT);
});
