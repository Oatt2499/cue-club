const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { Server } = require('socket.io');

const publicRoot = path.join(__dirname, 'public');
const types = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json' };
const server = http.createServer((req, res) => {
  let pathname; try { pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
  if (pathname === '/healthz') { res.writeHead(200, {'Content-Type':'application/json'}); return res.end(JSON.stringify({ok:true,service:'PB EBA'})); }
  const relative = pathname === '/' ? '/index.html' : pathname;
  const file = path.resolve(publicRoot, '.' + relative);
  if (!file.startsWith(publicRoot + path.sep) && file !== path.join(publicRoot, 'index.html')) {
    res.writeHead(403); return res.end('Forbidden');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control':'no-cache' });
    res.end(data);
  });
});

const io = new Server(server, { cors: { origin: true, methods: ['GET','POST'] }, transports: ['websocket','polling'] });
const rooms = new Map();
const MAX_PLAYERS = 4;
const WEAPONS={rifle:{mag:30,reserve:120,damage:34,rate:110},smg:{mag:40,reserve:160,damage:20,rate:75},sniper:{mag:5,reserve:30,damage:100,rate:850}};
const THREE_CLAMP = (v,min,max)=>Math.max(min,Math.min(max,v));
const ARENA_BLOCKS=[[-23,-13,6,1.5],[23,13,6,1.5],[-30,4,4.5,4],[30,-4,4.5,4],[-12,-12,2.5,1.5],[12,-14,2.5,1.5],[-17,10,2.5,1.5],[16,12,2.5,1.5],[0,-20,2.5,1.5],[0,18,2.5,1.5],[-8,-3,1,1],[8,4,1,1],[-28,20,1,1],[28,-20,1,1],[-2.85,3,2.65,.55],[6.15,-4,2.65,.55],[-25,9.72,.55,2.22],[22,-6.28,.55,2.22],[-35,-18,.55,.55],[-34,18,.55,.55],[35,18,.55,.55],[34,-18,.55,.55],[-6,-24,.55,.55],[6,24,.55,.55],[-18,22,.55,.55],[18,-22,.55,.55],[-36,0,.55,.55],[36,0,.55,.55],[-4,12,.55,.55],[4,-12,.55,.55],[-40,-28,4,.5],[-40,28,4,.5],[-32,-28,4,.5],[-32,28,4,.5],[-24,-28,4,.5],[-24,28,4,.5],[-16,-28,4,.5],[-16,28,4,.5],[-8,-28,4,.5],[-8,28,4,.5],[0,-28,4,.5],[0,28,4,.5],[8,-28,4,.5],[8,28,4,.5],[16,-28,4,.5],[16,28,4,.5],[24,-28,4,.5],[24,28,4,.5],[32,-28,4,.5],[32,28,4,.5],[40,-28,4,.5],[40,28,4,.5]];
function shotBlocked(x1,z1,x2,z2){
  const dx=x2-x1,dz=z2-z1;
  for(const [cx,cz,hx,hz] of ARENA_BLOCKS){
    let lo=0,hi=1,valid=true;
    for(const [origin,delta,min,max] of [[x1,dx,cx-hx,cx+hx],[z1,dz,cz-hz,cz+hz]]){
      if(Math.abs(delta)<1e-8){if(origin<min||origin>max){valid=false;break}}
      else{let a=(min-origin)/delta,b=(max-origin)/delta;if(a>b)[a,b]=[b,a];lo=Math.max(lo,a);hi=Math.min(hi,b);if(lo>hi){valid=false;break}}
    }
    if(valid&&hi>.02&&lo<.98)return true;
  }
  return false;
}
const playersScore = room => Math.max(0,...[...room.players.values()].map(p=>p.kills));
const cleanName = value => String(value || 'Soldier').replace(/[^a-zA-Z0-9ก-๙ _-]/g, '').trim().slice(0, 16) || 'Soldier';
const roomSummary = room => ({ id: room.id, name: room.name, mode: room.mode, map: room.map, players: room.players.size, maxPlayers: MAX_PLAYERS, status: room.status, private: room.private });

function finishMatch(room, reason='time',forcedWinner=null) {
  if (!room || room.status !== 'playing') return;
  room.status='finished'; clearTimeout(room.matchTimer);clearTimeout(room.bombTimer);clearTimeout(room.defuseTimer);
  const players=[...room.players.values()];
  let winner=forcedWinner||'เสมอ';
  if(!forcedWinner&&room.mode==='bomb')winner=reason==='time'?'ทีมฟ้า':'ทีมแดง';
  else if(!forcedWinner&&room.mode==='ffa'){const top=Math.max(0,...players.map(p=>p.kills));const leaders=players.filter(p=>p.kills===top);winner=leaders.length===1?leaders[0].name:'เสมอ';}
  else if(!forcedWinner&&room.mode!=='bomb'){const red=room.score.red||0,blue=room.score.blue||0;winner=red===blue?'เสมอ':(red>blue?'ทีมแดง':'ทีมฟ้า');}
  io.to(room.id).emit('match:end',{reason,winner,score:room.score,players});
  clearTimeout(room.resetTimer);
  room.resetTimer=setTimeout(()=>{if(!rooms.has(room.id)||room.status!=='finished')return;room.status='waiting';for(const p of room.players.values()){p.hp=100;p.weapon='rifle';p.ammo=30;p.reserve=120;p.reloading=false;p.ready=p.id===room.hostId;p.kills=0;p.deaths=0;}io.to(room.id).emit('room:state',{room:roomSummary(room),players:[...room.players.values()],hostId:room.hostId});io.emit('rooms:list',[...rooms.values()].filter(r=>!r.private&&r.status==='waiting').map(roomSummary));},8000);
  io.emit('rooms:list',[...rooms.values()].filter(r=>!r.private&&r.status==='waiting').map(roomSummary));
}

function leaveRoom(socket) {
  const id = socket.data.roomId;
  if (!id) return;
  const room = rooms.get(id);
  socket.leave(id);
  socket.data.roomId = null;
  if (!room) return;
  room.players.delete(socket.id);
  if(room.bomb?.defusingBy===socket.id){room.bomb.defusingBy=null;clearTimeout(room.defuseTimer);io.to(id).emit('bomb:state',{bomb:room.bomb,seconds:Math.max(0,Math.ceil((35000-(Date.now()-room.bomb.plantedAt))/1000))});}
  if (!room.players.size) { clearTimeout(room.matchTimer); clearTimeout(room.resetTimer); clearTimeout(room.bombTimer); clearTimeout(room.defuseTimer); rooms.delete(id); }
  else {
    if (room.hostId === socket.id) { room.hostId = room.players.keys().next().value; const nextHost=room.players.get(room.hostId); if(nextHost)nextHost.ready=true; }
    io.to(id).emit('room:state', { room: roomSummary(room), players: [...room.players.values()], hostId: room.hostId });
    if(room.status==='playing'&&room.players.size<2){const survivor=[...room.players.values()][0];const forced=room.mode==='ffa'?survivor?.name:(survivor?.team==='red'?'ทีมแดง':'ทีมฟ้า');finishMatch(room,'opponent_left',forced||'ไม่มีผู้ชนะ');}
  }
  io.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary));
}

io.on('connection', socket => {
  socket.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary));
  socket.on('room:list', () => socket.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary)));

  socket.on('room:create', (data = {}, ack = () => {}) => {
    const now=Date.now();if(now-(socket.data.lastRoomCreate||0)<1500)return ack({ok:false,error:'กรุณารอสักครู่ก่อนสร้างห้องใหม่'});socket.data.lastRoomCreate=now;
    leaveRoom(socket);
    let id; do { id=crypto.randomBytes(4).toString('hex').slice(0,6).toUpperCase(); } while(rooms.has(id));
    const player = { id: socket.id, name: cleanName(data.name), team: data.mode==='ffa'?'free':'red', ready: true, x: 0, y: 0, z: 0, yaw: 0, pitch: 0, hp: 100, kills: 0, deaths: 0 };
    const room = { id, name: cleanName(data.roomName || 'Tactical Room'), mode: ['tdm','ffa','bomb'].includes(data.mode) ? data.mode : 'tdm', map: 'training-yard', private: !!data.private, password: String(data.password || '').slice(0, 24), status: 'waiting', score:{red:0,blue:0}, hostId: socket.id, players: new Map([[socket.id, player]]), createdAt: Date.now() };
    rooms.set(id, room); socket.join(id); socket.data.roomId = id;
    ack({ ok: true, room: roomSummary(room), players: [...room.players.values()], hostId: room.hostId });
    io.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary));
  });

  socket.on('room:join', (data = {}, ack = () => {}) => {
    const room = rooms.get(String(data.id || '').toUpperCase());
    if (!room) return ack({ ok:false, error:'ไม่พบห้องนี้' });
    if (room.status !== 'waiting') return ack({ ok:false, error:'การแข่งขันเริ่มแล้ว' });
    if (room.players.size >= MAX_PLAYERS) return ack({ ok:false, error:'ห้องเต็มแล้ว' });
    if (room.private && room.password !== String(data.password || '')) return ack({ ok:false, error:'รหัสห้องไม่ถูกต้อง' });
    leaveRoom(socket);
    const team = room.mode === 'ffa' ? 'free' : ([...room.players.values()].filter(p => p.team === 'red').length <= [...room.players.values()].filter(p => p.team === 'blue').length ? 'red' : 'blue');
    const player = { id: socket.id, name: cleanName(data.name), team, ready:false, x:0, y:0, z:0, yaw:0, pitch:0, hp:100, kills:0, deaths:0, ammo:30, reserve:120, reloading:false };
    room.players.set(socket.id, player); socket.join(room.id); socket.data.roomId = room.id;
    const state = { room:roomSummary(room), players:[...room.players.values()], hostId:room.hostId };
    io.to(room.id).emit('room:state', state); ack({ ok:true, ...state });
    io.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary));
  });

  socket.on('room:leave', () => leaveRoom(socket));
  socket.on('player:ready', ready => {
    const room = rooms.get(socket.data.roomId); const p = room?.players.get(socket.id);
    if (!p || room.status !== 'waiting') return;
    p.ready = !!ready; io.to(room.id).emit('room:state', { room:roomSummary(room), players:[...room.players.values()], hostId:room.hostId });
  });
  socket.on('match:start', ack => {
    const room = rooms.get(socket.data.roomId);
    if (!room || room.hostId !== socket.id) return typeof ack === 'function' && ack({ok:false,error:'เฉพาะหัวหน้าห้องเท่านั้น'});
    if (room.players.size < 2) return typeof ack === 'function' && ack({ok:false,error:'ต้องมีผู้เล่นอย่างน้อย 2 คน'});
    if ([...room.players.values()].some(p=>p.id!==room.hostId&&!p.ready)) return typeof ack === 'function' && ack({ok:false,error:'รอผู้เล่นทุกคนกดพร้อมก่อน'});
    room.status = 'playing'; room.startedAt = Date.now(); room.score={red:0,blue:0};room.bomb={planted:false,defusingBy:null,site:{x:0,z:0}};
    const teamSpawns={red:0,blue:0,free:0}; for (const p of room.players.values()) { p.hp=100; p.kills=0; p.deaths=0; p.weapon='rifle'; p.ammo=30; p.reserve=120; p.reloading=false; const side=teamSpawns[p.team]||0; teamSpawns[p.team]=side+1; p.x=(side%2?8:-8); p.y=0; p.z=p.team==='blue'?-12:(p.team==='red'?12:(side<2?12:-12)); p.yaw=p.z>0?0:Math.PI; p.lastMoveAt=Date.now();p.spawnProtectedUntil=Date.now()+1500; }
    io.to(room.id).emit('match:started', { room:roomSummary(room), players:[...room.players.values()], score:room.score, endsAt:room.startedAt+(room.mode==='bomb'?120000:300000),bomb:room.bomb });
    room.matchTimer=setTimeout(()=>finishMatch(room,'time',room.mode==='bomb'?'ทีมฟ้า':null),room.mode==='bomb'?120000:300000);
    if (typeof ack === 'function') ack({ok:true});
    io.emit('rooms:list', [...rooms.values()].filter(r => !r.private && r.status === 'waiting').map(roomSummary));
  });
  socket.on('player:state', data => {
    const room = rooms.get(socket.data.roomId); const p = room?.players.get(socket.id);
    if (!p || p.hp<=0 || room.status !== 'playing' || !data) return;
    const now=Date.now();
    if(now-(p.lastStateAt||0)<30)return;
    const elapsed=Math.max(.03,Math.min(.25,(now-(p.lastMoveAt||now-50))/1000));
    const oldX=p.x,oldZ=p.z;
    const nx=Number.isFinite(data.x)?data.x:p.x, nz=Number.isFinite(data.z)?data.z:p.z;
    const dx=nx-p.x,dz=nz-p.z,dist=Math.hypot(dx,dz),maxStep=12*elapsed+.12;
    if(dist>maxStep){const scale=maxStep/dist;p.x+=dx*scale;p.z+=dz*scale;}else{p.x=THREE_CLAMP(nx,-38,38);p.z=THREE_CLAMP(nz,-38,38);}
    if(ARENA_BLOCKS.some(([x,z,hx,hz])=>Math.abs(p.x-x)<hx+.45&&Math.abs(p.z-z)<hz+.45)){p.x=oldX;p.z=oldZ;}
    p.y=0;p.lastStateAt=now;
    if(Number.isFinite(data.yaw))p.yaw=data.yaw;
    if(Number.isFinite(data.pitch))p.pitch=Math.max(-1.15,Math.min(1.15,data.pitch));
    p.lastMoveAt=now;
    if(room.mode==='bomb'&&room.bomb?.defusingBy===socket.id&&Math.hypot(p.x-room.bomb.site.x,p.z-room.bomb.site.z)>4.5){room.bomb.defusingBy=null;clearTimeout(room.defuseTimer);io.to(room.id).emit('bomb:state',{bomb:room.bomb,seconds:Math.max(0,Math.ceil((35000-(Date.now()-room.bomb.plantedAt))/1000))});}
    socket.to(room.id).volatile.emit('player:state', { id:socket.id, name:p.name, team:p.team, x:p.x,y:p.y,z:p.z,yaw:p.yaw,pitch:p.pitch });
  });
  socket.on('bomb:plant',ack=>{
    const room=rooms.get(socket.data.roomId),p=room?.players.get(socket.id);
    if(!room||room.status!=='playing'||room.mode!=='bomb'||!p||p.team!=='red'||p.hp<=0||room.bomb?.planted)return typeof ack==='function'&&ack({ok:false,error:'ไม่สามารถวางระเบิดได้'});
    if(Math.hypot(p.x-room.bomb.site.x,p.z-room.bomb.site.z)>4.5)return typeof ack==='function'&&ack({ok:false,error:'เข้าใกล้จุดวางระเบิดก่อน'});
    room.bomb.planted=true;room.bomb.plantedBy=p.id;room.bomb.plantedAt=Date.now();clearTimeout(room.matchTimer);
    room.bombTimer=setTimeout(()=>finishMatch(room,'bomb_exploded','ทีมแดง'),35000);
    io.to(room.id).emit('bomb:state',{bomb:room.bomb,seconds:35});
    if(typeof ack==='function')ack({ok:true});
  });
  socket.on('bomb:defuse',ack=>{
    const room=rooms.get(socket.data.roomId),p=room?.players.get(socket.id);
    if(!room||room.status!=='playing'||room.mode!=='bomb'||!p||p.team!=='blue'||p.hp<=0||!room.bomb?.planted||room.bomb.defusingBy)return typeof ack==='function'&&ack({ok:false,error:'ยังไม่สามารถเก็บกู้ได้'});
    if(Math.hypot(p.x-room.bomb.site.x,p.z-room.bomb.site.z)>4.5)return typeof ack==='function'&&ack({ok:false,error:'เข้าใกล้ระเบิดก่อน'});
    room.bomb.defusingBy=p.id;io.to(room.id).emit('bomb:state',{bomb:room.bomb,seconds:Math.max(0,Math.ceil((35000-(Date.now()-room.bomb.plantedAt))/1000))});
    room.defuseTimer=setTimeout(()=>{const current=rooms.get(room.id),defuser=current?.players.get(p.id);if(current?.status==='playing'&&current.bomb?.defusingBy===p.id&&defuser?.hp>0&&Math.hypot(defuser.x-current.bomb.site.x,defuser.z-current.bomb.site.z)<=4.5)finishMatch(current,'bomb_defused','ทีมฟ้า');},5000);
    if(typeof ack==='function')ack({ok:true});
  });
  socket.on('player:weapon', weapon => {
    const room=rooms.get(socket.data.roomId),p=room?.players.get(socket.id),spec=WEAPONS[weapon];
    if(!p||p.hp<=0||room.status!=='playing'||!spec||p.reloading)return;
    p.weapon=weapon;p.ammo=Math.min(p.ammo,spec.mag);p.lastShotAt=0;
    io.to(room.id).emit('player:ammo',{id:p.id,weapon:p.weapon,ammo:p.ammo,reserve:p.reserve});
  });
  socket.on('player:reload', ack => {
    const room=rooms.get(socket.data.roomId),p=room?.players.get(socket.id);
    const spec=WEAPONS[p?.weapon]||WEAPONS.rifle;
    if(!p||p.hp<=0||room.status!=='playing'||p.reloading||p.ammo>=spec.mag||p.reserve<=0)return typeof ack==='function'&&ack({ok:false});
    p.reloading=true;
    setTimeout(()=>{const current=rooms.get(room.id),player=current?.players.get(socket.id);if(!player||current.status!=='playing')return;const currentSpec=WEAPONS[player.weapon]||WEAPONS.rifle;const amount=Math.min(currentSpec.mag-player.ammo,player.reserve);player.ammo+=amount;player.reserve-=amount;player.reloading=false;io.to(room.id).emit('player:ammo',{id:player.id,weapon:player.weapon,ammo:player.ammo,reserve:player.reserve});},1400);
    if(typeof ack==='function')ack({ok:true});
  });
  socket.on('player:fire', () => {
    const room = rooms.get(socket.data.roomId);
    const shooter = room?.players.get(socket.id);
    if (!room || room.status !== 'playing' || !shooter || shooter.hp <= 0 || shooter.reloading || shooter.ammo <= 0) return;
    const now = Date.now();
    const weapon=WEAPONS[shooter.weapon]||WEAPONS.rifle;
    if (now - (shooter.lastShotAt || 0) < weapon.rate) return;
    shooter.lastShotAt = now; shooter.spawnProtectedUntil=0; shooter.ammo--;
    io.to(room.id).emit('player:ammo',{id:shooter.id,weapon:shooter.weapon,ammo:shooter.ammo,reserve:shooter.reserve});
    const yaw=shooter.yaw||0,pitch=shooter.pitch||0;
    const dir={x:Math.sin(yaw)*Math.cos(pitch),y:Math.sin(pitch),z:-Math.cos(yaw)*Math.cos(pitch)};
    let target=null,best=24,headshot=false;
    for(const candidate of room.players.values()){
      if(candidate.id===shooter.id||candidate.hp<=0||(candidate.spawnProtectedUntil||0)>now||shotBlocked(shooter.x,shooter.z,candidate.x,candidate.z))continue;
      if(room.mode==='tdm'&&candidate.team===shooter.team)continue;
      const vx=candidate.x-shooter.x,vz=candidate.z-shooter.z;
      for(const point of [{vy:0,head:true,radius:.27},{vy:-.45,head:false,radius:.76}]){
        const projection=vx*dir.x+point.vy*dir.y+vz*dir.z;
        if(projection<.1||projection>best)continue;
        const px=vx-projection*dir.x,py=point.vy-projection*dir.y,pz=vz-projection*dir.z;
        if(Math.hypot(px,py,pz)<=point.radius){target=candidate;best=projection;headshot=point.head;break;}
      }
    }
    io.to(room.id).emit('player:fire', { id:socket.id, direction:{yaw,pitch}, at:now });
    if (target) {
      target.hp = Math.max(0, target.hp - weapon.damage*(headshot?2:1));
      if (target.hp === 0) {
        shooter.kills++; target.deaths++;
        if(room.bomb?.defusingBy===target.id){room.bomb.defusingBy=null;clearTimeout(room.defuseTimer);io.to(room.id).emit('bomb:state',{bomb:room.bomb,seconds:Math.max(0,Math.ceil((35000-(Date.now()-room.bomb.plantedAt))/1000))});}
        if(room.mode==='tdm') room.score[shooter.team]=(room.score[shooter.team]||0)+1;
        else room.score.red=playersScore(room);
        io.to(room.id).emit('match:score',{score:room.score,mode:room.mode,players:[...room.players.values()]});
        if((room.mode==='tdm'&&room.score[shooter.team]>=20)||(room.mode==='ffa'&&shooter.kills>=20)){finishMatch(room,'limit');}
        io.to(room.id).emit('match:elimination', { shooterId:shooter.id, targetId:target.id, shooterName:shooter.name, targetName:target.name, shooterKills:shooter.kills, targetDeaths:target.deaths, headshot });
        setTimeout(() => {
          const current = rooms.get(room.id), p = current?.players.get(target.id);
          if (!p || current.status !== 'playing') return;
          p.hp=100; const spec=WEAPONS[p.weapon]||WEAPONS.rifle;p.ammo=spec.mag;p.reserve=spec.reserve; let spawn; do { spawn={x:(Math.random()-.5)*48,z:(Math.random()-.5)*48}; } while(ARENA_BLOCKS.some(([x,z,hx,hz])=>Math.abs(spawn.x-x)<hx+1&&Math.abs(spawn.z-z)<hz+1)); p.x=spawn.x; p.z=spawn.z; p.yaw=p.z>0?Math.PI:0; p.lastMoveAt=Date.now();p.spawnProtectedUntil=Date.now()+1500;
          io.to(room.id).emit('player:respawn', { id:p.id, x:p.x, y:p.y, z:p.z, yaw:p.yaw, hp:p.hp });io.to(room.id).emit('player:ammo',{id:p.id,weapon:p.weapon,ammo:p.ammo,reserve:p.reserve});
        }, 2500);
      }
      io.to(room.id).emit('match:hit', { shooterId:shooter.id, targetId:target.id, hp:target.hp, killed:target.hp===0, headshot });
    }
  });
  socket.on('disconnect', () => leaveRoom(socket));
});

const port = process.env.PORT || 3000;
server.listen(port, '0.0.0.0', () => console.log('PB EBA server listening on ' + port));
