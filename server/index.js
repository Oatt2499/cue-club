const path = require("path");
const http = require("http");
const express = require("express");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const PORT = process.env.PORT || 3000;
const rooms = new Map();

app.use(express.static(path.join(__dirname, "..", "public")));
app.get("/healthz", (_req, res) => res.status(200).json({ ok: true, app: "CUE CLUB" }));
app.get("*", (_req, res) => res.sendFile(path.join(__dirname, "..", "public", "index.html")));

function roomSnapshot(code) {
  const room = rooms.get(code);
  if (!room) return null;
  return { code, players: [...room.players.values()], maxPlayers: 4 };
}

io.on("connection", (socket) => {
  socket.on("joinRoom", ({ code, name } = {}, callback = () => {}) => {
    code = String(code || "").trim().toUpperCase().slice(0, 8);
    name = String(name || "Player").trim().slice(0, 18) || "Player";
    if (!/^[A-Z0-9]{3,8}$/.test(code)) return callback({ ok: false, error: "รหัสห้องต้องมี 3-8 ตัวอักษร/ตัวเลข" });

    let room = rooms.get(code);
    if (!room) {
      room = { players: new Map() };
      rooms.set(code, room);
    }
    if (room.players.size >= 4) return callback({ ok: false, error: "ห้องเต็มแล้ว (สูงสุด 4 คน)" });

    for (const [oldCode, oldRoom] of rooms) {
      if (oldRoom.players.has(socket.id)) {
        oldRoom.players.delete(socket.id);
        socket.leave(oldCode);
        if (oldRoom.players.size === 0) rooms.delete(oldCode);
        else io.to(oldCode).emit("roomUpdate", roomSnapshot(oldCode));
      }
    }

    room.players.set(socket.id, { id: socket.id, name });
    socket.join(code);
    callback({ ok: true, room: roomSnapshot(code) });
    io.to(code).emit("roomUpdate", roomSnapshot(code));
    io.to(code).emit("notice", `${name} เข้าห้องแล้ว`);
  });

  socket.on("leaveRoom", () => {
    for (const [code, room] of rooms) {
      if (room.players.has(socket.id)) {
        const player = room.players.get(socket.id);
        room.players.delete(socket.id);
        socket.leave(code);
        if (room.players.size === 0) rooms.delete(code);
        else {
          io.to(code).emit("roomUpdate", roomSnapshot(code));
          io.to(code).emit("notice", `${player.name} ออกจากห้อง`);
        }
      }
    }
  });

  socket.on("gameShot", ({ code, angle, power } = {}) => {
    code = String(code || "").trim().toUpperCase();
    const room = rooms.get(code);
    if (!room || !room.players.has(socket.id)) return;
    const safeAngle = Number(angle);
    const safePower = Math.max(5, Math.min(100, Number(power) || 45));
    if (!Number.isFinite(safeAngle)) return;
    io.to(code).emit("gameShot", { playerId: socket.id, angle: safeAngle, power: safePower });
  });

  socket.on("chat", (message) => {
    const msg = String(message || "").trim().slice(0, 160);
    if (!msg) return;
    for (const [code, room] of rooms) {
      if (room.players.has(socket.id)) {
        const player = room.players.get(socket.id);
        io.to(code).emit("chat", { name: player.name, message: msg });
        break;
      }
    }
  });

  socket.on("disconnect", () => {
    for (const [code, room] of rooms) {
      if (room.players.has(socket.id)) {
        const player = room.players.get(socket.id);
        room.players.delete(socket.id);
        if (room.players.size === 0) rooms.delete(code);
        else {
          io.to(code).emit("roomUpdate", roomSnapshot(code));
          io.to(code).emit("notice", `${player.name} หลุดจากห้อง`);
        }
      }
    }
  });
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`CUE CLUB listening on ${PORT}`);
});
