import express from "express";
import cors from "cors";
import session from "express-session";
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

const PASSWORD = process.env.PANEL_PASSWORD;
const SECRET = process.env.SESSION_SECRET;
const ORIGIN = process.env.PANEL_ORIGIN;

if (!PASSWORD || !SECRET) {
  throw new Error("PANEL_PASSWORD atau SESSION_SECRET belum diset!");
}

app.set("trust proxy", 1);
app.use(cors({
  origin: ORIGIN,
  credentials: true,
  methods: ["GET", "POST"],
  allowedHeaders: ["Content-Type"]
}));
app.use(express.json({ limit: "10kb" }));

app.use(session({
  name: "villain.sid",
  secret: SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    secure: true,
    sameSite: "none",
    maxAge: 24 * 60 * 60 * 1000
  }
}));

function auth(req, res, next) {
  if (!req.session.owner) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
}

app.post("/api/login", (req, res) => {
  const password = String(req.body.password || "");

  if (password !== PASSWORD) {
    return res.status(401).json({ error: "Password salah" });
  }

  req.session.regenerate(err => {
    if (err) return res.status(500).json({ error: "Login gagal" });

    req.session.owner = true;
    res.json({ success: true });
  });
});

app.post("/api/owner/logout", (req, res) => {
  req.session.destroy(() => {
    res.clearCookie("villain.sid", {
      httpOnly: true,
      secure: true,
      sameSite: "none"
    });
    res.json({ success: true });
  });
});

app.get("/api/owner/check", auth, (req, res) => {
  res.json({ authenticated: true });
});

app.use("/api", auth);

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

    sock.ev.on("connection.update", async update => {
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
        const code = lastDisconnect?.error?.output?.statusCode;

        sock = null;
        connecting = false;
        qrData = null;

        if (code === DisconnectReason.loggedOut) {
          status = "disconnected";
        } else {
          status = "disconnected";
        }
      }
    });
  } catch (error) {
    connecting = false;
    status = "error";
    lastError = error.message;
    sock = null;
    throw error;
  }
}

app.get("/", (req, res) => {
  res.send("VILLAIN PANEL API is running.");
});

app.get("/api/status", (req, res) => {
  res.json({ status, connecting, lastError });
});

app.post("/api/connect/qr", async (req, res) => {
  try {
    if (!sock && !connecting) await startWhatsApp();

    res.json({
      success: true,
      status,
      message: "QR sedang disiapkan"
    });
  } catch {
    res.status(500).json({ error: "Gagal memulai koneksi" });
  }
});

app.get("/api/qr", (req, res) => {
  if (!qrData) {
    return res.status(404).json({ error: "QR belum tersedia", status });
  }
  res.json({ qr: qrData });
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

    fs.rmSync(sessionPath, { recursive: true, force: true });
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: "Logout gagal" });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VILLAIN PANEL berjalan di port " + PORT);
});
