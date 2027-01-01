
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

const app = express();
const PORT = process.env.PORT || 3000;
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

// Protect every API endpoint
app.use("/api", (req, res, next) => {
  if (req.headers["x-panel-key"] !== API_KEY) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  next();
});

let sock = null;
let status = "offline";
let qrImage = null;
let pairingCode = null;
let lastError = null;
let starting = false;

const sessionPath = "./session";

async function startWhatsApp() {
  if (sock || starting) return;
  starting = true;

  try {
    fs.mkdirSync(sessionPath, { recursive: true });

    const { state, saveCreds } =
      await useMultiFileAuthState(sessionPath);

    sock = makeWASocket({
      auth: state,
      logger: P({ level: "silent" }),
      printQRInTerminal: false
    });

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async update => {
      const { connection, qr, lastDisconnect } = update;

      if (qr) {
        qrImage = await QRCode.toDataURL(qr);
        pairingCode = null;
        status = "waiting_for_qr";
      }

      if (connection === "connecting") {
        status = "connecting";
      }

      if (connection === "open") {
        status = "online";
        qrImage = null;
        pairingCode = null;
        lastError = null;
        console.log("[WhatsApp] Connected");
      }

      if (connection === "close") {
        const code =
          lastDisconnect?.error?.output?.statusCode;

        status = "offline";
        qrImage = null;
        pairingCode = null;
        sock = null;

        if (code === DisconnectReason.loggedOut) {
          lastError = "WhatsApp logged out. Reconnect required.";
          console.log("[WhatsApp] Logged out");
        } else {
          lastError = "Connection closed. Start again.";
          console.log("[WhatsApp] Connection closed:", code);
        }
      }
    });

    starting = false;
  } catch (error) {
    starting = false;
    sock = null;
    status = "offline";
    lastError = error.message;
    console.error("[WhatsApp]", error.message);
    throw error;
  }
}

// Status
app.get("/api/status", (req, res) => {
  res.json({
    status,
    connected: status === "online",
    pairingCode,
    qrReady: Boolean(qrImage),
    error: lastError
  });
});

// Request QR login
app.post("/api/connect/qr", async (req, res) => {
  try {
    if (status === "online") {
      return res.json({ message: "Already connected" });
    }

    await startWhatsApp();

    res.json({
      message: "WhatsApp connection started",
      status
    });
  } catch (error) {
    res.status(500).json({ error: "Could not start connection" });
  }
});

// Retrieve QR image
app.get("/api/qr", (req, res) => {
  if (!qrImage) {
    return res.status(404).json({ error: "QR not ready" });
  }

  res.json({ qr: qrImage });
});

// Request pairing code
app.post("/api/connect/pair", async (req, res) => {
  try {
    const phone = String(req.body.phone || "").replace(/\D/g, "");

    if (!/^[1-9][0-9]{7,14}$/.test(phone)) {
      return res.status(400).json({
        error: "Enter a valid international phone number without +"
      });
    }

    if (sock || starting) {
      return res.status(409).json({
        error: "Stop the current connection first"
      });
    }

    await startWhatsApp();

    const code = await sock.requestPairingCode(phone);
    pairingCode = code;
    status = "waiting_for_pairing";

    res.json({ pairingCode: code });
  } catch (error) {
    lastError = "Pairing request failed";
    res.status(500).json({ error: lastError });
  }
});

// Stop and logout
app.post("/api/logout", async (req, res) => {
  try {
    if (sock) {
      await sock.logout();
      sock = null;
    }

    status = "offline";
    qrImage = null;
    pairingCode = null;

    if (fs.existsSync(sessionPath)) {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    }

    res.json({ message: "WhatsApp logged out" });
  } catch (error) {
    res.status(500).json({ error: "Logout failed" });
  }
});

app.get("/", (req, res) => {
  res.send("VILLAIN PANEL WhatsApp Engine is running.");
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("VILLAIN Engine running on port " + PORT);
});
