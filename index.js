const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: process.env.ALLOWED_ORIGIN || '*' }, pingInterval: 25000, pingTimeout: 20000 });
const db = new Database(process.env.DB_FILE || path.join(__dirname, 'cueclub.sqlite'));
db.pragma('journal_mode = WAL');
db.exec(`CREATE TABLE IF NOT EXISTS players(id TEXT PRIMARY KEY, name TEXT NOT NULL, coins INTEGER NOT NULL DEFAULT 1000, cue INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS match_log(id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT, winner TEXT, mode TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP);`);
const getPlayer = db.prepare('SELECT * FROM players WHERE id=?');
const createPlayer = db.prepare('INSERT OR IGNORE INTO players(id,name,coins) VALUES(?,?,1000)');
const updateName = db.prepare('UPDATE players SET name=? WHERE id=?');
const rooms = new Map();
const cues = [
  {name:'Classic Ash',price:0},{name:'Midnight Carbon',price:250},{name:'Ocean Blue',price:400},
  {name:'Crimson Edge',price:550},{name:'Golden Crown',price:900},{name:'Emerald Pro',price:700},
  {name:'Neon Pulse',price:850},{name:'Royal Marble',price:1100},{name:'Shadow Flame',price:1300},{name:'Celestial',price:1600}
];
const cleanName = s => String(s||'Player').replace(/[<>\u0000-\u001f]/g,'').trim().slice(0,18) || 'Player';
const publicRoom = r => ({code:r.code, mode:r.mode, format:r.format, count:r.players.length, max:4, host:r.players[0]?.name || 'Host'});
function playerInfo(id){ const p=getPlayer.get(id); return {id:p.id,name:p.name,coins:p.coins,cue:p.cue,wins:p.wins}; }
function emitRoom(r){ io.to(r.code).emit('room:update',{...publicRoom(r),players:r.players.map(p=>({id:p.id,name:p.name,team:p.team,ready:p.ready})),started:r.started,turn:r.turn}); }
function leaveRoom(socket){
  const code=socket.data.room; if(!code)return;
  const r=rooms.get(code); socket.leave(code); socket.data.room=null;
  if(!r)return;
  r.players=r.players.filter(p=>p.id!==socket.data.playerId);
  if(r.players.length===0)rooms.delete(code); else { if(r.turn>=r.players.length)r.turn=0; emitRoom(r); }
  io.emit('rooms:list',Array.from(rooms.values()).filter(x=>!x.private&&!x.started).map(publicRoom));
}
app.use(express.static(path.join(__dirname,'../public')));
app.get('/health',(_,res)=>res.json({ok:true,service:'CUE CLUB',rooms:rooms.size}));
app.get('/api/cues',(_,res)=>res.json(cues));
app.get('/api/rooms',(_,res)=>res.json(Array.from(rooms.values()).filter(r=>!r.private&&!r.started).map(publicRoom)));

io.on('connection',socket=>{
  socket.on('player:login',(payload,ack=()=>{})=>{
    let id=String(payload?.id||'').slice(0,64);
    if(!/^[a-zA-Z0-9_-]{8,64}$/.test(id)) id=crypto.randomUUID();
    const name=cleanName(payload?.name); createPlayer.run(id,name); updateName.run(name,id);
    socket.data.playerId=id; socket.data.name=name;
    ack({ok:true,player:playerInfo(id),cues});
  });
  socket.on('rooms:get',()=>socket.emit('rooms:list',Array.from(rooms.values()).filter(r=>!r.private&&!r.started).map(publicRoom)));
  socket.on('room:create',(payload,ack=()=>{})=>{
    if(!socket.data.playerId)return ack({ok:false,error:'Please enter a player name first.'});
    leaveRoom(socket);
    const code=(payload?.private?crypto.randomBytes(3).toString('hex').toUpperCase():crypto.randomBytes(2).toString('hex').toUpperCase());
    const mode=payload?.mode==='snooker'?'snooker':'pool';
    const format=payload?.format==='2v2'?'2v2':'ffa';
    const r={code,mode,format,private:!!payload?.private,players:[],started:false,turn:0,state:null,created:Date.now()};
    rooms.set(code,r); r.players.push({id:socket.data.playerId,name:socket.data.name,team:0,ready:true}); socket.join(code);socket.data.room=code;
    emitRoom(r);ack({ok:true,room:publicRoom(r),players:r.players});io.emit('rooms:list',Array.from(rooms.values()).filter(x=>!x.private&&!x.started).map(publicRoom));
  });
  socket.on('room:join',(payload,ack=()=>{})=>{
    if(!socket.data.playerId)return ack({ok:false,error:'Please enter a player name first.'});
    const code=String(payload?.code||'').toUpperCase().replace(/[^A-Z0-9]/g,'');const r=rooms.get(code);
    if(!r)return ack({ok:false,error:'Room not found.'});if(r.started)return ack({ok:false,error:'Match already started.'});if(r.players.length>=4)return ack({ok:false,error:'Room is full.'});if(r.players.some(p=>p.id===socket.data.playerId))return ack({ok:false,error:'You are already in this room.'});
    leaveRoom(socket);const team=r.format==='2v2'?(r.players.length%2):0;r.players.push({id:socket.data.playerId,name:socket.data.name,team,ready:true});socket.join(code);socket.data.room=code;emitRoom(r);ack({ok:true,room:publicRoom(r),players:r.players});io.emit('rooms:list',Array.from(rooms.values()).filter(x=>!x.private&&!x.started).map(publicRoom));
  });
  socket.on('room:leave',()=>leaveRoom(socket));
  socket.on('match:start',(ack=()=>{})=>{
    const r=rooms.get(socket.data.room);if(!r)return ack({ok:false,error:'Join a room first.'});if(r.players[0]?.id!==socket.data.playerId)return ack({ok:false,error:'Only the room host can start.'});if(r.players.length<2)return ack({ok:false,error:'Need at least 2 players.'});
    r.started=true;r.turn=0;r.state={shot:0,balls:null};emitRoom(r);io.to(r.code).emit('match:started',{mode:r.mode,format:r.format,players:r.players,turn:r.players[0].id});ack({ok:true});io.emit('rooms:list',Array.from(rooms.values()).filter(x=>!x.private&&!x.started).map(publicRoom));
  });
  socket.on('match:shot',(shot,ack=()=>{})=>{
    const r=rooms.get(socket.data.room);if(!r||!r.started)return ack({ok:false,error:'Match is not active.'});
    const current=r.players[r.turn];if(!current||current.id!==socket.data.playerId)return ack({ok:false,error:'Not your turn.'});
    const angle=Number(shot?.angle),power=Number(shot?.power);if(!Number.isFinite(angle)||!Number.isFinite(power)||power<1||power>100)return ack({ok:false,error:'Invalid shot.'});
    r.state={...(r.state||{}),shot:(r.state?.shot||0)+1,lastShot:{by:socket.data.playerId,angle,power,at:Date.now()}};
    r.turn=(r.turn+1)%r.players.length;io.to(r.code).emit('match:shot', {by:socket.data.playerId,angle,power,shot:r.state.shot,nextTurn:r.players[r.turn]?.id});ack({ok:true});
  });
  socket.on('match:finish',(payload,ack=()=>{})=>{
    const r=rooms.get(socket.data.room);if(!r||!r.started)return ack({ok:false,error:'No active match.'});
    const winner=r.players.find(p=>p.id===payload?.winnerId);if(!winner)return ack({ok:false,error:'Invalid winner.'});
    // Beta placeholder: result settlement is host-reported and must be replaced by server-verified game rules before real rewards.
    const reward=100;const tx=db.transaction(()=>{db.prepare('UPDATE players SET coins=coins+100,wins=wins+1 WHERE id=?').run(winner.id);db.prepare('INSERT INTO match_log(room,winner,mode) VALUES(?,?,?)').run(r.code,winner.id,r.mode);});tx();
    io.to(r.code).emit('match:ended',{winnerId:winner.id,winner:winner.name,reward});r.started=false;r.state=null;r.turn=0;emitRoom(r);ack({ok:true});
  });
  socket.on('shop:buy',(payload,ack=()=>{})=>{
    const p=getPlayer.get(socket.data.playerId);const cue=Number(payload?.cue);if(!p||!Number.isInteger(cue)||!cues[cue])return ack({ok:false,error:'Invalid cue.'});
    if(p.cue===cue)return ack({ok:false,error:'Already equipped.'});if(p.coins<cues[cue].price)return ack({ok:false,error:'Not enough coins.'});
    db.prepare('UPDATE players SET coins=coins-?,cue=? WHERE id=?').run(cues[cue].price,cue,p.id);ack({ok:true,player:playerInfo(p.id)});
  });
  socket.on('disconnect',()=>leaveRoom(socket));
});
const port=process.env.PORT||3000;server.listen(port,()=>console.log(`CUE CLUB listening on ${port}`));
