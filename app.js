import {
  HandLandmarker,
  FilesetResolver
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/+esm";

/* =====================================================================
   GOJO SKILL - hiệu ứng chú thuật bằng cử chỉ tay (fan-made, để quay TikTok giải trí)
   Toàn bộ JavaScript nằm trong file này. Các phần:
   1) Cấu hình   2) Công cụ nhỏ   3) Nhận diện cử chỉ   4) Âm thanh   5) Giao diện phụ
   6) Hiệu ứng: Xanh, Đỏ, Tím, Vô Hạn, Vô Lượng Không Xứ
   7) Camera + AI + vòng lặp chính
   ===================================================================== */

/* ===================== 1) CẤU HÌNH ===================== */
const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm";
const MODEL_URL = "https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task";

// Nhãn Trái/Phải có thể bị ngược do camera trước. Nếu thấy sai, đổi true thành false.
const SWAP_HANDEDNESS = true;

// Các ngưỡng nhận diện cử chỉ (chỉnh ở đây nếu nhận diện chưa chuẩn)
const GESTURE = {
  FINGER_RATIO: 1.12, // ngón duỗi nếu đầu ngón xa cổ tay hơn khớp giữa x số này (tăng = khó duỗi hơn)
  CROSS_TOUCH: 0.12,  // hai đầu ngón (trỏ, giữa) dính sát nhau: cách nhau < số này x cỡ lòng bàn tay
  CROSS_GAP: 0.35,    // hai đầu ngón đã bắt chéo nhau (đảo thứ tự) và cách nhau < số này x cỡ lòng bàn tay
  THUMB_RATIO: 0.7,   // ngón cái duỗi nếu đầu ngón cái cách gốc ngón trỏ > số này x cỡ lòng bàn tay (để phân biệt 4 và 5 ngón)
  HOLD_FRAMES: 5,     // số khung hình giữ cử chỉ trước khi tính (khoảng 0,15 giây)
  HOLD_CROSS: 8,      // riêng vắt chéo phải giữ lâu hơn một chút để khỏi bật nhầm
  OTHER_FRAMES: 12,   // cử chỉ "khác" phải giữ lâu hơn mới làm hiệu ứng tắt
  LOST_FRAMES: 20     // mất tay quá số khung này thì coi như đã bỏ tay xuống
};

// Thông số các chiêu
const SKILL = {
  DOMAIN_SECONDS: 8,    // Vô Lượng Không Xứ kéo dài bao nhiêu giây
  DOMAIN_COOLDOWN: 2,   // nghỉ bao nhiêu giây trước khi mở lại được
  MERGE_SECONDS: 2.4,   // giây để hai quả cầu Xanh + Đỏ to dần gộp lại thành Tím khổng lồ
  PURPLE_AUTO_LAUNCH: 2,// quả cầu Tím khổng lồ tự bắn đi sau số giây này nếu bạn chưa nắm tay
  PURPLE_COOLDOWN: 3    // nghỉ bao nhiêu giây sau khi bắn Tím
};

const GESTURE_LABELS = {
  none: "--", fist: "nắm tay", one: "1 ngón (Xanh)", two: "2 ngón (Đỏ)", three: "3 ngón (Hắc Thiểm)",
  four: "4 ngón (Phản Chuyển)", cross: "vắt chéo (Vô Lượng Không Xứ)", five: "5 ngón (Vô Hạn)", other: "khác"
};

/* ===================== 2) CÔNG CỤ NHỎ ===================== */
const video = document.getElementById("video");
const canvas = document.getElementById("overlay");
const ctx = canvas.getContext("2d");
const stageEl = document.getElementById("stage");
const lensLayer = document.getElementById("lensLayer"); // lớp riêng cho thấu kính / sóng khúc xạ (không bị bloom)
const lctx = lensLayer.getContext("2d");
const frameEl = document.getElementById("frame");
const hudEl = document.getElementById("hud");
const hudModel = document.getElementById("hudModel");
const hudWarn = document.getElementById("hudWarn");
const hudHands = document.getElementById("hudHands");
const hudState = document.getElementById("hudState");
const hudCode = document.getElementById("hudCode");
const captionEl = document.getElementById("caption");
const capJp = document.getElementById("capJp");
const capVi = document.getElementById("capVi");
const startBtn = document.getElementById("startBtn");
const stopBtn = document.getElementById("stopBtn");
const switchBtn = document.getElementById("switchBtn");
const skelBtn = document.getElementById("skelBtn");
const soundBtn = document.getElementById("soundBtn");
const fsBtn = document.getElementById("fsBtn");
const recordBtn = document.getElementById("recordBtn");
const ratioBtn = document.getElementById("ratioBtn");
const domainBtn = document.getElementById("domainBtn");
const codeBtn = document.getElementById("codeBtn");
const toolbarEl = document.getElementById("toolbar");
const recDot = document.getElementById("recDot");
const resultEl = document.getElementById("result");
const resultVideo = document.getElementById("resultVideo");
const saveBtn = document.getElementById("saveBtn");
const closeResultBtn = document.getElementById("closeResult");

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);
const easeInOut = (t) => t * t * (3 - 2 * t);
let aspect = 0.75;   // tỉ lệ rộng/cao của camera đang dùng
let mirrored = true; // camera trước hiển thị lật gương, camera sau thì không
const perf = { ema: 0.016, low: false, count: 0 }; // tự giảm chất lượng nếu máy chạy chậm

// Tạo sẵn một "đốm sáng" mờ để vẽ nhanh hơn trên iPhone
function makeGlowSprite(size, stops) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  stops.forEach(([o, col]) => grad.addColorStop(o, col));
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}
function drawSprite(sprite, x, y, radius, alpha) {
  if (radius <= 0) return;
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
}
// Vệt sáng ngang kiểu ống kính điện ảnh: kéo giãn một đốm sáng thành dải mỏng
function drawFlare(sprite, x, y, halfW, h, alpha) {
  if (halfW <= 0) return;
  ctx.globalAlpha = clamp(alpha, 0, 1);
  ctx.drawImage(sprite, x - halfW, y - h / 2, halfW * 2, Math.max(1, h));
}
const BONES = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17]
];
// Đốm sáng tắt dần theo quy luật nghịch đảo bình phương (như ánh sáng thật): lõi trắng nóng, đuôi dài màu rgb
function makeLightSprite(size, rgb, k = 0.09) {
  const edge = 1 / (1 + Math.pow(1 / k, 2));
  const stops = [0, 0.02, 0.05, 0.09, 0.14, 0.2, 0.28, 0.38, 0.5, 0.65, 0.82, 1].map((x) => {
    const a = clamp((1 / (1 + Math.pow(x / k, 2)) - edge) / (1 - edge), 0, 1);
    const w = clamp(1 - x / 0.3, 0, 1);
    const c = rgb.map((v) => Math.round(lerp(v, 255, w)));
    return [x, `rgba(${c[0]},${c[1]},${c[2]},${a.toFixed(3)})`];
  });
  return makeGlowSprite(size, stops);
}
// Vòng sóng khúc xạ: hình camera trong một vành tròn bị phóng to / thu nhỏ nhẹ, như sóng làm méo không khí
function refractRing(cx, cy, R, thick, zoom, alpha) {
  if (thick < 3 || R < 6 || alpha <= 0.02) return;
  lctx.save();
  lctx.globalAlpha = clamp(alpha, 0, 1);
  lctx.beginPath();
  lctx.arc(cx, cy, R + thick / 2, 0, 6.283);
  lctx.arc(cx, cy, Math.max(1, R - thick / 2), 0, 6.283);
  lctx.clip("evenodd");
  lctx.translate(cx, cy);
  lctx.scale(zoom, zoom);
  lctx.translate(-cx, -cy);
  lctx.drawImage(video, 0, 0, canvas.width, canvas.height);
  lctx.restore();
}
// Ánh sáng của quả cầu hắt lên các ngón tay: gần cầu thì sáng hơn
function handLight(info, hue, ox, oy, power) {
  if (!info || power <= 0.02) return;
  const u = info.palmSize, p = info.points;
  ctx.save();
  ctx.lineCap = "round";
  ctx.strokeStyle = `hsl(${hue},100%,58%)`;
  ctx.lineWidth = u * 0.17;
  for (const [a, b] of BONES) {
    const mx = (p[a].x + p[b].x) / 2, my = (p[a].y + p[b].y) / 2;
    const k = clamp(1 - Math.hypot(mx - ox, my - oy) / (u * 4.5), 0, 1);
    if (k <= 0.02) continue;
    ctx.globalAlpha = 0.14 * k * k * power;
    ctx.beginPath();
    ctx.moveTo(p[a].x, p[a].y);
    ctx.lineTo(p[b].x, p[b].y);
    ctx.stroke();
  }
  ctx.restore();
}
// Canvas đang bị lật gương bằng CSS, nên chữ phải lật ngược lại để đọc được
function drawUnmirrored(fn) {
  if (!mirrored) { fn(); return; }
  ctx.save();
  ctx.translate(canvas.width, 0);
  ctx.scale(-1, 1);
  fn();
  ctx.restore();
}

// Tia sét: đường gấp khúc + một nét rộng mờ (quầng sáng) + một nét mảnh sáng (lõi)
function boltPoints(x1, y1, x2, y2, segs, jit) {
  const pts = [{ x: x1, y: y1 }];
  const dx = x2 - x1, dy = y2 - y1;
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len, ny = dx / len;
  for (let i = 1; i < segs; i++) {
    const f = i / segs;
    const o = (Math.random() - 0.5) * 2 * jit * Math.sin(Math.PI * f);
    pts.push({ x: x1 + dx * f + nx * o, y: y1 + dy * f + ny * o });
  }
  pts.push({ x: x2, y: y2 });
  return pts;
}
function strokeBolt(pts, hue, width, alpha) {
  ctx.globalAlpha = 1;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.beginPath();
  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  ctx.strokeStyle = `hsla(${hue},100%,60%,${alpha * 0.35})`;
  ctx.lineWidth = width * 3.5;
  ctx.stroke();
  ctx.strokeStyle = `hsla(${hue},100%,92%,${alpha})`;
  ctx.lineWidth = width;
  ctx.stroke();
}

// "Thấu kính": phóng to (zoom > 1) hoặc thu nhỏ (zoom < 1) hình camera trong một vòng tròn, viền mờ dần
const lensScratch = document.createElement("canvas");
function lens(cx, cy, R, zoom, alpha = 1) {
  if (R < 6 || alpha <= 0.01) return;
  const W = canvas.width, H = canvas.height;
  const S = Math.min(640, Math.ceil(2 * R));
  const k = S / (2 * R);
  lensScratch.width = S;
  lensScratch.height = S;
  const t = lensScratch.getContext("2d");
  const sw = (2 * R) / zoom;
  const sx = cx - sw / 2, sy = cy - sw / 2;
  const x0 = Math.max(0, sx), y0 = Math.max(0, sy);
  const x1 = Math.min(W, sx + sw), y1 = Math.min(H, sy + sw);
  if (x1 <= x0 || y1 <= y0) return;
  const fx0 = (x0 - sx) / sw, fy0 = (y0 - sy) / sw, fx1 = (x1 - sx) / sw, fy1 = (y1 - sy) / sw;
  t.drawImage(video, x0, y0, x1 - x0, y1 - y0, fx0 * S, fy0 * S, (fx1 - fx0) * S, (fy1 - fy0) * S);
  // làm mờ dần ra rìa để không còn đường viền cứng
  t.globalCompositeOperation = "destination-in";
  const g = t.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
  g.addColorStop(0, "rgba(0,0,0,1)");
  g.addColorStop(0.7, "rgba(0,0,0,0.9)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  t.fillStyle = g;
  t.fillRect(0, 0, S, S);
  lctx.save();
  lctx.globalAlpha = clamp(alpha, 0, 1);
  lctx.drawImage(lensScratch, cx - R, cy - R, 2 * R, 2 * R);
  lctx.restore();
}

/* ===================== 3) NHẬN DIỆN CỬ CHỈ ===================== */
function analyzeHand(landmarks) {
  const p = landmarks.map((l) => ({ x: l.x * canvas.width, y: l.y * canvas.height }));
  const palmSize = dist(p[0], p[9]) || 1;
  const pairs = [[8, 6], [12, 10], [16, 14], [20, 18]];
  // ext = [trỏ, giữa, áp út, út] có đang duỗi không
  const ext = pairs.map(([tip, pip]) => dist(p[0], p[tip]) > dist(p[0], p[pip]) * GESTURE.FINGER_RATIO);
  const count = ext.filter(Boolean).length;
  // điểm tin cậy (0-100) từng ngón để hiện trên bảng "Code đang chạy" và nhãn ngón
  const ratios = pairs.map(([tip, pip]) => dist(p[0], p[tip]) / (dist(p[0], p[pip]) || 1));
  const thumbScore = dist(p[4], p[5]) / (palmSize * GESTURE.THUMB_RATIO);
  const fingerOn = [thumbScore > 1, ...ext];
  const fingerPct = [Math.round(clamp((thumbScore - 0.4) / 0.9, 0, 1) * 100), ...ratios.map((r) => Math.round(clamp((r - 0.85) / 0.5, 0, 1) * 100))];

  // vắt chéo: trỏ + giữa duỗi, hai đầu ngón dính sát nhau (hoặc đã bắt chéo)
  const tipGap = dist(p[8], p[12]) / palmSize;
  // "đảo thứ tự": đầu ngón trỏ nằm sang phía bên kia ngón giữa so với lúc ở gốc ngón
  const ax = p[9].x - p[0].x, ay = p[9].y - p[0].y, al = Math.hypot(ax, ay) || 1;
  const side = (q) => (ax * (q.y - p[0].y) - ay * (q.x - p[0].x)) / al;
  const reversed = (side(p[8]) - side(p[12])) * (side(p[5]) - side(p[9])) < 0;
  const crossed = ext[0] && ext[1] && !ext[2] && !ext[3] &&
    (tipGap < GESTURE.CROSS_TOUCH || (reversed && tipGap < GESTURE.CROSS_GAP));

  let name = "other";
  if (crossed) name = "cross";
  else if (count === 0) name = "fist";
  else if (count === 1 && ext[0]) name = "one";
  else if (count === 2 && ext[0] && ext[1]) name = "two";
  else if (count === 3) name = "three";
  else if (count === 4) name = thumbScore > 1 ? "five" : "four";

  const ids = [0, 5, 9, 13, 17];
  const center = {
    x: ids.reduce((s, i) => s + p[i].x, 0) / ids.length,
    y: ids.reduce((s, i) => s + p[i].y, 0) / ids.length
  };
  let dx = p[8].x - p[5].x, dy = p[8].y - p[5].y;
  const len = Math.hypot(dx, dy) || 1;
  dx /= len; dy /= len;

  return {
    name, count, tipGap, center, palmSize, fingerOn, fingerPct,
    tip: p[8],                                          // đầu ngón trỏ
    mid: { x: (p[8].x + p[12].x) / 2, y: (p[8].y + p[12].y) / 2 }, // giữa hai đầu ngón (trỏ + giữa)
    dir: { x: dx, y: dy },                              // hướng ngón trỏ
    points: p
  };
}

// Giữ cử chỉ ổn định vài khung hình để tránh nhấp nháy
function createGestureTracker() {
  let stable = "none", candidate = "none", candCount = 0, lost = 0;
  return {
    update(name) {
      const prev = stable;
      if (name === null) {
        lost++;
        candidate = "none";
        candCount = 0;
        if (lost > GESTURE.LOST_FRAMES) stable = "none";
      } else {
        lost = 0;
        if (name === candidate) candCount++;
        else { candidate = name; candCount = 1; }
        const need = name === "other" ? GESTURE.OTHER_FRAMES : name === "cross" ? GESTURE.HOLD_CROSS : GESTURE.HOLD_FRAMES;
        if (candCount >= need) stable = name;
      }
      return { stable, prev, changed: stable !== prev };
    },
    reset() { stable = "none"; candidate = "none"; candCount = 0; lost = 0; },
    get stable() { return stable; }
  };
}

/* ===================== 4) ÂM THANH (tạo bằng WebAudio, không cần file) ===================== */
const sfx = (() => {
  let ac = null, master = null, bus = null, dest = null, noiseBuf = null, muted = false;
  const voices = {};

  function makeIR(sec) {
    const len = Math.floor(ac.sampleRate * sec);
    const buf = ac.createBuffer(2, len, ac.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = buf.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 2.5);
    }
    return buf;
  }

  function init() {
    if (ac) return;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      ac = new AC();
      // chuỗi âm thanh: bus -> (vang) -> master -> nén -> loa (và bộ ghi video)
      const comp = ac.createDynamicsCompressor();
      comp.threshold.value = -20;
      comp.ratio.value = 6;
      master = ac.createGain();
      master.gain.value = muted ? 0 : 0.6;
      bus = ac.createGain();
      const conv = ac.createConvolver();
      conv.buffer = makeIR(1.8);
      const wet = ac.createGain();
      wet.gain.value = 0.28;
      bus.connect(master);
      bus.connect(conv); conv.connect(wet); wet.connect(master);
      master.connect(comp);
      comp.connect(ac.destination);
      if (ac.createMediaStreamDestination) { dest = ac.createMediaStreamDestination(); comp.connect(dest); }
      const len = ac.sampleRate * 2;
      noiseBuf = ac.createBuffer(1, len, ac.sampleRate);
      const d = noiseBuf.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    } catch (e) {
      console.warn("Không bật được âm thanh:", e);
      ac = null;
    }
  }
  function ready() {
    if (!ac) return false;
    if (ac.state === "suspended") ac.resume();
    return true;
  }

  // một tiếng "tít" có cao độ trượt từ f0 đến f1
  function tone(type, f0, f1, dur, vol, delay = 0) {
    try {
      if (!ready()) return;
      const t = ac.currentTime + delay;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = type;
      o.frequency.setValueAtTime(f0, t);
      o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.06, dur / 3));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(bus);
      o.start(t); o.stop(t + dur + 0.05);
    } catch (e) { console.warn(e); }
  }
  // tiếng gió/xì (nhiễu lọc dải) có tần số quét từ f0 đến f1
  function noise(dur, vol, f0, f1, delay = 0, q = 1, type = "bandpass") {
    try {
      if (!ready()) return;
      const t = ac.currentTime + delay;
      const s = ac.createBufferSource();
      s.buffer = noiseBuf; s.loop = true;
      const f = ac.createBiquadFilter();
      f.type = type; f.Q.value = q;
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(vol, t + Math.min(0.08, dur / 3));
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(bus);
      s.start(t); s.stop(t + dur + 0.05);
    } catch (e) { console.warn(e); }
  }

  /* ---- các âm kéo dài khi còn giữ cử chỉ ---- */
  function fadeOut(g, nodes, extra) {
    return () => {
      try {
        const t = ac.currentTime;
        g.gain.cancelScheduledValues(t);
        g.gain.setValueAtTime(Math.max(g.gain.value, 0.0001), t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        nodes.forEach((n) => { try { n.stop(t + 0.4); } catch (e) { /* đã dừng */ } });
        if (extra) extra();
      } catch (e) { console.warn(e); }
    };
  }
  function osc(type, f, to, g) {
    const o = ac.createOscillator();
    o.type = type; o.frequency.value = f;
    o.connect(to); o.start();
    return o;
  }
  const builders = {
    // Xanh: tiếng ù trầm có nhịp rung, tăng dần cao độ, kèm tiếng gió hút
    blue() {
      const t = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.17, t + 0.6);
      g.connect(bus);
      const o1 = osc("sine", 80, g);
      o1.frequency.linearRampToValueAtTime(112, t + 0.9);
      const o2g = ac.createGain(); o2g.gain.value = 0.45; o2g.connect(g);
      const o2 = osc("triangle", 168, o2g);
      const lfo = ac.createOscillator(); lfo.frequency.value = 5.5;
      const lg = ac.createGain(); lg.gain.value = 5;
      lfo.connect(lg); lg.connect(o1.frequency); lfo.start();
      const n = ac.createBufferSource(); n.buffer = noiseBuf; n.loop = true;
      const f = ac.createBiquadFilter(); f.type = "bandpass"; f.frequency.value = 900; f.Q.value = 3;
      const ng = ac.createGain(); ng.gain.value = 0.06;
      n.connect(f); f.connect(ng); ng.connect(g); n.start();
      return { stop: fadeOut(g, [o1, o2, lfo, n]) };
    },
    // Đỏ: tiếng rền thấp và tiếng nổ lách tách
    red() {
      const t = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.4);
      g.connect(bus);
      const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 240; lp.connect(g);
      const o = osc("sawtooth", 55, lp);
      const o2 = osc("square", 82.5, lp);
      const n = ac.createBufferSource(); n.buffer = noiseBuf; n.loop = true;
      const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 3000;
      const ng = ac.createGain(); ng.gain.value = 0.025;
      n.connect(hp); hp.connect(ng); ng.connect(g); n.start();
      const timer = setInterval(() => { if (Math.random() < 0.65) noise(0.04, 0.28, 2500 + Math.random() * 3000, 1200, 0, 1, "highpass"); }, 75);
      return { stop: fadeOut(g, [o, o2, n], () => clearInterval(timer)) };
    },
    // Phản Chuyển: âm "pad" ấm và dịu, hợp âm trưởng nhấp nhô nhẹ
    heal() {
      const t = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.1, t + 0.9);
      g.connect(bus);
      const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 1800; lp.connect(g);
      const nodes = [];
      [[392, 0], [523.25, 4], [659.25, -4], [783.99, 2]].forEach(([f, det], i) => {
        const og = ac.createGain(); og.gain.value = i === 0 ? 0.55 : 0.4; og.connect(lp);
        const o = osc("sine", f, og);
        o.detune.value = det * 3;
        nodes.push(o);
      });
      const trem = ac.createOscillator(); trem.frequency.value = 0.6;
      const tg = ac.createGain(); tg.gain.value = 0.03;
      trem.connect(tg); tg.connect(g.gain); trem.start();
      nodes.push(trem);
      return { stop: fadeOut(g, nodes) };
    },
    // Hắc Thiểm: tiếng rền rất trầm kèm tiếng xì điện
    black() {
      const t = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.16, t + 0.3);
      g.connect(bus);
      const lp = ac.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 180; lp.connect(g);
      const o = osc("sawtooth", 46, lp);
      const o2 = osc("sine", 92, lp);
      const n = ac.createBufferSource(); n.buffer = noiseBuf; n.loop = true;
      const hp = ac.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 5000;
      const ng = ac.createGain(); ng.gain.value = 0.03;
      n.connect(hp); hp.connect(ng); ng.connect(g); n.start();
      return { stop: fadeOut(g, [o, o2, n]) };
    },
    // Vô Hạn: âm "pad" lấp lánh nhẹ như cầu kính rung
    inf() {
      const t = ac.currentTime;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.1, t + 0.8);
      g.connect(bus);
      const nodes = [];
      [[523.25, 0], [783.99, 4], [1046.5, -4], [1567.98, 2]].forEach(([f, det], i) => {
        const og = ac.createGain(); og.gain.value = i < 2 ? 0.5 : 0.22; og.connect(g);
        const o = osc("sine", f, og);
        o.detune.value = det * 3;
        nodes.push(o);
      });
      const trem = ac.createOscillator(); trem.frequency.value = 0.9;
      const tg = ac.createGain(); tg.gain.value = 0.03;
      trem.connect(tg); tg.connect(g.gain); trem.start();
      nodes.push(trem);
      return { stop: fadeOut(g, nodes) };
    }
  };

  return {
    init,
    getStream() { return dest ? dest.stream : null; },
    setMuted(m) { muted = m; if (master) master.gain.value = m ? 0 : 0.6; },
    // bật/tắt âm kéo dài: "blue" | "red" | "inf"
    hold(name, on) {
      try {
        if (on) { if (!voices[name] && ready()) voices[name] = builders[name](); }
        else if (voices[name]) { const v = voices[name]; delete voices[name]; v.stop(); }
      } catch (e) { console.warn(e); }
    },
    stopAll() { Object.keys(voices).forEach((k) => this.hold(k, false)); },

    // âm "một lần" khi bắt đầu chiêu
    infinityBig() { tone("sine", 110, 110, 1.8, 0.16); tone("sine", 880, 880, 1.4, 0.1); tone("sine", 1318.5, 1318.5, 1.6, 0.07, 0.04); tone("sine", 1760, 1760, 1.2, 0.05, 0.08); noise(0.8, 0.1, 600, 6000, 0, 1.4); },
    blackFlash() { noise(0.14, 0.35, 6000, 900, 0, 0.8, "highpass"); tone("sine", 130, 38, 0.3, 0.4); tone("square", 900, 180, 0.09, 0.12); },
    blackBurst() {
      noise(0.16, 0.6, 9000, 1200, 0, 0.8, "highpass");
      tone("sine", 70, 20, 2.0, 0.75, 0.1); noise(1.5, 0.42, 2500, 60, 0.1, 0.7);
      tone("sawtooth", 220, 50, 0.5, 0.25); noise(0.5, 0.3, 700, 90, 0.05, 1);
    },
    surge() {
      tone("sine", 200, 1200, 1.2, 0.25); tone("triangle", 300, 1800, 1.2, 0.09); noise(1.2, 0.2, 500, 6000, 0, 1.2);
      tone("sine", 392, 392, 1.8, 0.09, 0.8); tone("sine", 523.25, 523.25, 1.8, 0.08, 0.8); tone("sine", 659.25, 659.25, 1.8, 0.07, 0.8);
      tone("sine", 90, 30, 1.2, 0.5, 1.0);
    },
    detonate() { tone("sine", 110, 35, 0.7, 0.7); noise(0.6, 0.5, 4000, 80, 0, 0.8); noise(0.2, 0.4, 7000, 1500, 0, 0.8, "highpass"); },
    blue() { tone("sine", 300, 900, 0.5, 0.2); noise(0.7, 0.12, 400, 3500, 0, 2); tone("sine", 1400, 1400, 0.25, 0.04, 0.35); },
    red() { tone("sine", 140, 40, 0.4, 0.5); noise(0.45, 0.3, 3500, 200, 0, 1.4); tone("sawtooth", 300, 70, 0.4, 0.1); },
    infinity() { tone("sine", 880, 880, 1.4, 0.1); tone("sine", 1318.5, 1318.5, 1.4, 0.07, 0.04); tone("sine", 1760, 1760, 1.0, 0.04, 0.08); noise(0.6, 0.08, 800, 6000, 0, 1.5); },
    purple() {
      const m = SKILL.MERGE_SECONDS;
      tone("sine", 70, 700, m, 0.3); tone("triangle", 140, 1400, m, 0.07);
      noise(m, 0.22, 200, 5000, 0, 1);
    },
    purpleBoom() {
      tone("sine", 65, 22, 2.2, 0.7); noise(1.8, 0.4, 1500, 60, 0, 0.7); noise(0.5, 0.35, 6000, 800, 0, 0.8, "highpass");
      noise(0.5, 0.4, 9000, 2500, 0.05, 0.8, "highpass"); tone("triangle", 3000, 1200, 0.15, 0.12, 0.05);
    },
    launch() { noise(0.5, 0.35, 400, 5000, 0, 1.2); tone("sine", 200, 700, 0.3, 0.15); },
    bounce() { tone("sine", 160, 60, 0.14, 0.35); noise(0.06, 0.22, 5000, 1500, 0, 0.8, "highpass"); },
    punch() { tone("sine", 90, 24, 0.7, 0.85); noise(0.25, 0.55, 3500, 300, 0, 0.8); noise(0.5, 0.45, 9000, 2500, 0.05, 0.8, "highpass"); tone("triangle", 2600, 1300, 0.14, 0.12, 0.05); },
    domain() {
      const D = SKILL.DOMAIN_SECONDS;
      // tụ lực rồi nổ lúc mở lãnh địa (giây 0,8)
      noise(0.8, 0.35, 200, 7000, 0, 1); tone("sine", 100, 900, 0.8, 0.2);
      tone("sine", 90, 28, 1.8, 0.7, 0.8); noise(1.6, 0.4, 3500, 70, 0.8, 0.7);
      noise(0.6, 0.35, 8000, 1500, 0.8, 0.8, "highpass");
      // âm nền vũ trụ kéo dài đến cuối
      const span = D - 1.8;
      tone("sine", 50, 50.5, span, 0.32, 0.9);
      tone("sawtooth", 100, 100.5, span, 0.04, 0.9);
      tone("sine", 1200, 1240, span, 0.025, 1.2);
      tone("sine", 1800, 1760, span, 0.015, 1.4);
      // giây cuối: hút ngược vào rồi tắt
      noise(1.0, 0.3, 5000, 150, D - 1, 0.9);
    },
    domainEnd() { tone("sine", 80, 30, 1.2, 0.7); noise(1.0, 0.35, 2500, 100, 0, 0.8); }
  };
})();

/* ===================== 5) GIAO DIỆN PHỤ: chữ tên chiêu, rung, chớp ===================== */
const CAPTION_THEME = {
  blue: ["#3da2ff", "#cfe6ff"], red: ["#ff2e4d", "#ffd0d8"], purple: ["#a45cff", "#ecd9ff"],
  void: ["#5ee7ff", "#d8fbff"], inf: ["#7fb4ff", "#dbe8ff"],
  black: ["#ff2040", "#ffd0d6"], heal: ["#5effc0", "#dffff3"], surge: ["#8fd0ff", "#e6f3ff"]
};
const cap = { jp: "", vi: "", theme: "", start: 0, until: 0 }; // để vẽ chữ vào video khi quay
let captionTimer = 0, shakeUntil = 0, invertUntil = 0;

function showCaption(jp, vi, seconds, theme) {
  capJp.textContent = jp;
  capVi.textContent = vi;
  captionEl.className = "caption " + theme;
  void captionEl.offsetWidth; // để hiệu ứng chạy lại từ đầu
  captionEl.classList.add("show");
  clearTimeout(captionTimer);
  captionTimer = setTimeout(() => captionEl.classList.remove("show"), seconds * 1000);
  const n = performance.now();
  cap.jp = jp; cap.vi = vi; cap.theme = theme; cap.start = n; cap.until = n + seconds * 1000;
}
function shakeScreen() {
  stageEl.classList.add("shake");
  setTimeout(() => stageEl.classList.remove("shake"), 600);
  shakeUntil = performance.now() + 500;
}
function invertFlash() {
  stageEl.classList.add("invert");
  setTimeout(() => stageEl.classList.remove("invert"), 140);
  invertUntil = performance.now() + 140;
}

// Vẽ chữ tên chiêu lên khung hình quay (vì chữ trên trang không tự có trong video)
function drawCaptionOn(rc, W, H, n) {
  if (!cap.theme || n > cap.until) return;
  const a = Math.min(1, (n - cap.start) / 350, (cap.until - n) / 350);
  if (a <= 0) return;
  const [glow, soft] = CAPTION_THEME[cap.theme] || CAPTION_THEME.blue;
  const lines = cap.jp.split("\n");
  const big = Math.round(W * (cap.theme === "void" ? 0.13 : 0.14));
  const small = Math.round(big * 0.42);
  rc.save();
  rc.globalAlpha = a;
  rc.textAlign = "center";
  rc.textBaseline = "middle";
  rc.shadowColor = glow;
  rc.shadowBlur = big * 0.4;
  rc.fillStyle = "#fff";
  let y = H * 0.84;
  rc.font = `800 ${big}px -apple-system, "Helvetica Neue", sans-serif`;
  rc.fillText(lines[lines.length - 1], W / 2, y);
  if (lines.length > 1) {
    rc.font = `800 ${small}px -apple-system, "Helvetica Neue", sans-serif`;
    rc.fillText(lines[0], W / 2, y - big * 0.78);
  }
  rc.shadowBlur = small * 0.6;
  rc.fillStyle = soft;
  rc.font = `500 ${Math.round(W * 0.04)}px -apple-system, "Helvetica Neue", sans-serif`;
  rc.fillText(cap.vi, W / 2, y + big * 0.7);
  rc.restore();
}

/* ===================== 6a) CHIÊU XANH (Lapse): lực hút - 1 ngón ===================== */
function createBlueOrb() {
  const core = makeLightSprite(128, [60, 150, 255], 0.1);
  const bloom = makeGlowSprite(128, [
    [0, "rgba(90,170,255,0.55)"], [0.5, "rgba(40,90,255,0.2)"], [1, "rgba(0,30,200,0)"]
  ]);
  let power = 0, active = false, info = null, x = 0, y = 0, r = 0, init = false, blocked = false, scale = 1, scaleT = 1;
  let parts = [], acc = 0, rings = [], ringAcc = 0, pull = null, pullK = 0;

  return {
    setHand(i) { if (i) info = i; },
    setActive(on) { if (!on) blocked = false; active = on && !blocked; },
    setScale(k) { scaleT = k; },
    // nắm tay: quả cầu nổ tung (trả về vị trí để vẽ vụ nổ), rồi chỉ hiện lại khi bạn đổi cử chỉ
    detonate() {
      if (power < 0.4 || !init) return null;
      const out = { x: this.x, y: this.y, r: Math.max(r, 12), hue: 210, dx: info ? info.dir.x : 0, dy: info ? info.dir.y : -1 };
      power = 0; active = false; blocked = true; init = false;
      return out;
    },
    setPull(p, k) { pull = p; pullK = k; },
    get x() { return pull ? lerp(x, pull.x, pullK) : x; },
    get y() { return pull ? lerp(y, pull.y, pullK) : y; },
    get power() { return power; },
    reset() { power = 0; active = false; info = null; init = false; parts = []; rings = []; pull = null; pullK = 0; },

    draw(now, dt) {
      power = active ? Math.min(1, power + dt / 0.9) : Math.max(0, power - dt * 2.5);
      scale = lerp(scale, scaleT, Math.min(1, dt * 2));
      if (power <= 0.01 || !info) { if (power <= 0.01) init = false; return; }
      const u = info.palmSize;
      r = u * 0.5 * scale * easeInOut(power);
      const ax = info.tip.x + info.dir.x * (r * 1.1 + u * 0.15);
      const ay = info.tip.y + info.dir.y * (r * 1.1 + u * 0.15);
      if (!init) { x = ax; y = ay; init = true; }
      else { x += (ax - x) * 0.4; y += (ay - y) * 0.4; }
      const cx = this.x, cy = this.y;

      lens(cx, cy, r * 2.4, 1.5, power);
      for (const g of rings) {
        const f = g.age / 1.1;
        if (f < 1) refractRing(cx, cy, r * (3.2 - 2.1 * f), r * 0.5, 0.93, Math.sin(f * Math.PI) * 0.9 * power);
      }
      handLight(info, 208, cx, cy, power);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      drawSprite(bloom, cx, cy, r * 9, 0.18 * power);
      drawSprite(bloom, cx, cy, r * 4.4, 0.75 * power);
      drawFlare(bloom, cx, cy, r * 6.5, r * 0.3, 0.7 * power);
      drawSprite(core, cx, cy, r * 2.1, 0.85 * power);

      // sóng hút: vòng sáng thu nhỏ dần vào tâm (ngược với sóng đẩy của chiêu Đỏ)
      ringAcc += dt;
      if (ringAcc > 0.55) { ringAcc = 0; rings.push({ age: 0 }); }
      for (const g of rings) {
        g.age += dt;
        const f = g.age / 1.1;
        if (f >= 1) continue;
        ctx.globalAlpha = Math.sin(f * Math.PI) * 0.7 * power;
        ctx.strokeStyle = "hsl(205,100%,78%)";
        ctx.lineWidth = Math.max(1.5, r * 0.05);
        ctx.beginPath();
        ctx.arc(cx, cy, r * (3.2 - 2.1 * f), 0, 6.283);
        ctx.stroke();
      }
      rings = rings.filter((g) => g.age < 1.1);

      // các nhánh xoáy ốc và vành xoay
      const rot = now / 500;
      ctx.lineCap = "round";
      ctx.lineWidth = Math.max(1.2, r * 0.045);
      ctx.globalAlpha = 1;
      for (let k = 0; k < 5; k++) {
        ctx.beginPath();
        for (let s = 0; s <= 16; s++) {
          const f = s / 16;
          const a = rot * (1 + 0.15 * k) + k * 1.2566 + f * 4.6;
          const rad = r * (0.12 + 1.0 * f);
          const px = cx + Math.cos(a) * rad, py = cy + Math.sin(a) * rad;
          if (s) ctx.lineTo(px, py); else ctx.moveTo(px, py);
        }
        ctx.strokeStyle = `hsla(${200 + k * 6},100%,${78 - k * 3}%,${0.6 * power})`;
        ctx.stroke();
      }
      for (let e = 0; e < 2; e++) {
        ctx.beginPath();
        ctx.ellipse(cx, cy, r * (1.45 - e * 0.18), r * (0.4 + e * 0.12), rot * (0.6 + e * 0.5) + e * 1.2, 0, 6.283);
        ctx.strokeStyle = `hsla(200,100%,88%,${(0.7 - e * 0.25) * power})`;
        ctx.lineWidth = Math.max(1.2, r * 0.04);
        ctx.stroke();
      }
      drawSprite(core, cx, cy, r * 0.75, power);

      // hạt bị hút xoáy vào tâm, có vệt đuôi
      acc += 80 * dt;
      while (acc >= 1) { acc--; parts.push({ a: rand(0, 6.283), d: r * rand(1.8, 4.4), px: null, py: null }); }
      ctx.lineWidth = Math.max(1.2, r * 0.025);
      for (const p of parts) {
        p.a += dt * (2 + (6 * r) / Math.max(p.d, 1));
        p.d -= dt * (r * 1.3 + p.d * 1.0);
        const qx = cx + Math.cos(p.a) * p.d, qy = cy + Math.sin(p.a) * p.d;
        if (p.px !== null) {
          ctx.strokeStyle = `hsla(200,100%,85%,${0.85 * power})`;
          ctx.beginPath();
          ctx.moveTo(p.px, p.py);
          ctx.lineTo(qx, qy);
          ctx.stroke();
        }
        p.px = qx; p.py = qy;
      }
      parts = parts.filter((p) => p.d > r * 0.3);
      ctx.restore();
    }
  };
}

/* ===================== 6b) CHIÊU ĐỎ (Reversal): lực đẩy - 2 ngón ===================== */
function createRedOrb() {
  const core = makeLightSprite(128, [255, 60, 40], 0.1);
  const bloom = makeGlowSprite(128, [
    [0, "rgba(255,70,60,0.55)"], [0.5, "rgba(220,20,40,0.2)"], [1, "rgba(120,0,20,0)"]
  ]);
  let power = 0, active = false, info = null, x = 0, y = 0, r = 0, init = false, blocked = false, scale = 1, scaleT = 1;
  let rings = [], ringAcc = 0, parts = [], acc = 0, pull = null, pullK = 0;

  return {
    setHand(i) { if (i) info = i; },
    setActive(on) { if (!on) blocked = false; active = on && !blocked; },
    setScale(k) { scaleT = k; },
    // nắm tay: quả cầu nổ tung (trả về vị trí để vẽ vụ nổ), rồi chỉ hiện lại khi bạn đổi cử chỉ
    detonate() {
      if (power < 0.4 || !init) return null;
      const out = { x: this.x, y: this.y, r: Math.max(r, 12), hue: 5, dx: info ? info.dir.x : 0, dy: info ? info.dir.y : -1 };
      power = 0; active = false; blocked = true; init = false;
      return out;
    },
    setPull(p, k) { pull = p; pullK = k; },
    get x() { return pull ? lerp(x, pull.x, pullK) : x; },
    get y() { return pull ? lerp(y, pull.y, pullK) : y; },
    get power() { return power; },
    reset() { power = 0; active = false; info = null; init = false; rings = []; parts = []; pull = null; pullK = 0; },

    draw(now, dt) {
      power = active ? Math.min(1, power + dt / 0.7) : Math.max(0, power - dt * 2.5);
      scale = lerp(scale, scaleT, Math.min(1, dt * 2));
      if (power <= 0.01 || !info) { if (power <= 0.01) init = false; return; }
      const u = info.palmSize;
      r = u * 0.5 * scale * easeInOut(power);
      const ax = info.mid.x + info.dir.x * (r * 1.0 + u * 0.2);
      const ay = info.mid.y + info.dir.y * (r * 1.0 + u * 0.2);
      if (!init) { x = ax; y = ay; init = true; }
      else { x += (ax - x) * 0.4; y += (ay - y) * 0.4; }
      const cx = this.x, cy = this.y;

      lens(cx, cy, r * 2.5, 0.78 + 0.03 * Math.sin(now / 55), power);
      for (const g of rings) {
        const f = g.age / 0.85;
        if (f < 1) refractRing(cx, cy, r * (1 + f * 2.8), r * 0.55, 1.07, (1 - f) * 0.9 * power);
      }
      handLight(info, 4, cx, cy, power);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const flick = 0.92 + 0.08 * Math.sin(now / 45);
      drawSprite(bloom, cx, cy, r * 9, 0.2 * power);
      drawSprite(bloom, cx, cy, r * 4.4 * flick, 0.8 * power);
      drawFlare(bloom, cx, cy, r * 6.5, r * 0.3, 0.7 * power);
      drawSprite(core, cx, cy, r * 2.2, 0.6 * power);

      // gai lửa nhọn xoay chậm quanh quả cầu
      ctx.globalAlpha = 1;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * 6.283 + now / 1100 + Math.sin(now / 200 + i) * 0.06;
        const len = r * (1.35 + 0.5 * Math.sin(now / 75 + i * 2.1) * (i % 2 ? 1 : 0.6) + (i % 2 ? 0.25 : 0));
        const bw = r * (i % 2 ? 0.14 : 0.2);
        const ca = Math.cos(a), sa = Math.sin(a), px = -sa, py = ca;
        const b0x = cx + ca * r * 0.7, b0y = cy + sa * r * 0.7;
        ctx.fillStyle = `hsla(${8 + (i % 3) * 8},100%,${62 + (i % 2) * 10}%,${0.8 * power})`;
        ctx.beginPath();
        ctx.moveTo(b0x + px * bw, b0y + py * bw);
        ctx.lineTo(cx + ca * len, cy + sa * len);
        ctx.lineTo(b0x - px * bw, b0y - py * bw);
        ctx.closePath();
        ctx.fill();
      }
      // vành sáng và xoáy lửa bên trong
      ctx.lineCap = "round";
      ctx.strokeStyle = `hsla(12,100%,78%,${0.85 * power})`;
      ctx.lineWidth = Math.max(1.5, r * 0.06);
      ctx.beginPath();
      ctx.arc(cx, cy, r * 0.92, 0, 6.283);
      ctx.stroke();
      ctx.lineWidth = Math.max(1.2, r * 0.045);
      for (let k = 0; k < 3; k++) {
        ctx.beginPath();
        for (let s = 0; s <= 12; s++) {
          const f = s / 12;
          const a = -now / 350 + k * 2.094 + f * 3.6;
          const rad = r * (0.1 + 0.8 * f);
          if (s) ctx.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad); else ctx.moveTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
        }
        ctx.strokeStyle = `hsla(${30 + k * 8},100%,75%,${0.6 * power})`;
        ctx.stroke();
      }
      drawSprite(core, cx, cy, r * 0.7, power);

      // sóng đẩy lan ra ngoài
      ringAcc += dt;
      if (ringAcc > 0.5) { ringAcc = 0; rings.push({ age: 0 }); }
      for (const g of rings) {
        g.age += dt;
        const f = g.age / 0.85;
        if (f >= 1) continue;
        ctx.globalAlpha = (1 - f) * 0.9 * power;
        ctx.strokeStyle = "rgb(255,120,110)";
        ctx.lineWidth = Math.max(1.5, r * 0.12 * (1 - f));
        ctx.beginPath();
        ctx.arc(cx, cy, r * (1 + f * 2.8), 0, 6.283);
        ctx.stroke();
      }
      rings = rings.filter((g) => g.age < 0.85);

      // tia lửa bị đẩy văng ra, có vệt đuôi
      acc += 55 * dt;
      while (acc >= 1) {
        acc--;
        const a = rand(0, 6.283), s = r * rand(2, 5);
        parts.push({ x: cx + Math.cos(a) * r * 0.9, y: cy + Math.sin(a) * r * 0.9, vx: Math.cos(a) * s, vy: Math.sin(a) * s, age: 0 });
      }
      ctx.lineWidth = Math.max(1.2, r * 0.035);
      for (const p of parts) {
        p.age += dt; p.x += p.vx * dt; p.y += p.vy * dt;
        ctx.globalAlpha = Math.max(0, 1 - p.age / 0.6) * power;
        ctx.strokeStyle = `hsl(${rand(15, 40)},100%,75%)`;
        ctx.beginPath();
        ctx.moveTo(p.x - p.vx * 0.07, p.y - p.vy * 0.07);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
      }
      parts = parts.filter((p) => p.age < 0.6);
      ctx.restore();
    }
  };
}

/* ===================== 6c) CHIÊU TÍM (Hollow Purple): Xanh + Đỏ hợp lại - 2 tay ===================== */
function createPurple(hooks) {
  const glow = makeLightSprite(128, [160, 80, 255], 0.12);
  const streak = makeGlowSprite(128, [
    [0, "rgba(255,255,255,0.95)"], [0.35, "rgba(200,140,255,0.55)"], [1, "rgba(120,50,255,0)"]
  ]);
  let state = "idle", start = 0, cooldownUntil = 0, lastP = 0, unit = 80;
  let debris = [];
  const M = { x: 0, y: 0 };
  const FIRE_TIME = 2.8;

  function sphere(x, y, r, now, a) {
    lens(x, y, r * 2.6, 1.9, a);
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    drawSprite(glow, x, y, r * 8, 0.16 * a);
    drawSprite(glow, x, y, r * 3.6, 0.5 * a);
    ctx.restore();
    // lõi tối, viền tím sáng
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(6,0,18,${0.97 * a})`);
    g.addColorStop(0.72, `rgba(60,10,130,${0.9 * a})`);
    g.addColorStop(0.96, `rgba(190,120,255,${0.95 * a})`);
    g.addColorStop(1, "rgba(190,120,255,0)");
    ctx.globalAlpha = 1;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, 6.283);
    ctx.fill();
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    ctx.lineCap = "round";
    // vành sáng + xoáy ốc tím
    ctx.strokeStyle = `hsla(280,100%,82%,${0.9 * a})`;
    ctx.lineWidth = Math.max(2, r * 0.045);
    ctx.beginPath();
    ctx.arc(x, y, r * 0.98, 0, 6.283);
    ctx.stroke();
    ctx.strokeStyle = `rgba(255,255,255,${0.8 * a})`;
    ctx.lineWidth = Math.max(1, r * 0.02);
    ctx.stroke();
    ctx.lineWidth = Math.max(1.2, r * 0.022);
    for (let k = 0; k < 4; k++) {
      ctx.beginPath();
      for (let s = 0; s <= 14; s++) {
        const f = s / 14;
        const an = now / 420 + k * 1.5708 + f * 4;
        const rad = r * (0.15 + 0.8 * f);
        if (s) ctx.lineTo(x + Math.cos(an) * rad, y + Math.sin(an) * rad); else ctx.moveTo(x + Math.cos(an) * rad, y + Math.sin(an) * rad);
      }
      ctx.strokeStyle = `hsla(${270 + k * 8},100%,75%,${0.55 * a})`;
      ctx.stroke();
    }
    const w = Math.max(1.5, r * 0.035);
    for (let i = 0; i < 9; i++) {
      const an = rand(0, 6.283), l = r * rand(0.3, 0.9);
      strokeBolt(boltPoints(x + Math.cos(an) * r, y + Math.sin(an) * r, x + Math.cos(an) * (r + l), y + Math.sin(an) * (r + l), 5, l * 0.18), rand(265, 295), w, 0.9 * a);
    }
    ctx.restore();
  }

  function release(now) {
    state = "flying"; lastP = 0;
    hooks.onLaunch(M.x, M.y, unit * 1.7, now);
  }

  function spawnDebris() {
    debris = [];
    for (let i = 0; i < 140; i++) {
      const an = rand(0, 6.283), sp = unit * rand(2, 9);
      debris.push({ x: M.x, y: M.y, vx: Math.cos(an) * sp, vy: Math.sin(an) * sp, age: 0, life: rand(0.8, 1.7), hue: rand(262, 300) });
    }
  }

  return {
    get busy() { return state !== "idle"; },
    get phase() { return state; },
    get merging() { return state === "merge"; },
    get firing() { return state === "fire" || state === "flying"; },
    get pullK() { return state === "merge" ? lastP : state === "hold" ? 1 : 0; },
    get pull() { return M; },
    reset() { state = "idle"; lastP = 0; debris = []; },

    // pair = { mx, my, unit } (giữa hai bàn tay Xanh và Đỏ) hoặc null; wantRelease = có tay nắm lại
    update(now, pair, wantRelease) {
      if (state === "idle") {
        if (pair && now >= cooldownUntil) {
          state = "merge"; start = now; lastP = 0;
          M.x = pair.mx; M.y = pair.my; unit = pair.unit;
          hooks.onMerge();
        }
      } else if (state === "merge") {
        if (pair) { M.x = pair.mx; M.y = pair.my; unit = pair.unit; }
        const p = (now - start) / 1000 / SKILL.MERGE_SECONDS;
        lastP = clamp(p, 0, 1);
        if (wantRelease && p > 0.4) release(now);
        else if (!pair) { state = "idle"; lastP = 0; }
        else if (p >= 1) { state = "hold"; start = now; lastP = 1; }
      } else if (state === "hold") {
        if (pair) { M.x = pair.mx; M.y = pair.my; unit = pair.unit; }
        if (wantRelease || !pair || (now - start) / 1000 > SKILL.PURPLE_AUTO_LAUNCH) release(now);
      }
    },
    // quả cầu Tím khổng lồ đã nảy xong và nổ tại (x, y)
    fireAt(now, x, y) {
      state = "fire"; start = now; M.x = x; M.y = y; lastP = 0;
      spawnDebris();
      hooks.onFire(x, y, unit, now);
    },

    draw(now, dt) {
      if (state === "merge") {
        const p = lastP;
        sphere(M.x, M.y, unit * (0.25 + 1.45 * easeInOut(p)), now, clamp((p - 0.1) * 1.8, 0, 1));
      } else if (state === "hold") {
        sphere(M.x, M.y, unit * 1.7 * (1 + 0.03 * Math.sin(now / 90)), now, 1);
      } else if (state === "fire") {
        const t = (now - start) / 1000;
        if (t > FIRE_TIME) { state = "idle"; cooldownUntil = now + SKILL.PURPLE_COOLDOWN * 1000; debris = []; return; }
        const W = canvas.width, H = canvas.height;
        const maxR = Math.hypot(W, H) * 0.75;
        const haze = 1 - clamp((t - 0.5) / 2.3, 0, 1);

        // viền màn hình nhuộm tím
        const vg = ctx.createRadialGradient(M.x, M.y, Math.min(W, H) * 0.2, M.x, M.y, maxR);
        vg.addColorStop(0, "rgba(90,30,190,0)");
        vg.addColorStop(1, `rgba(90,30,190,${0.5 * haze})`);
        ctx.globalAlpha = 1;
        ctx.fillStyle = vg;
        ctx.fillRect(0, 0, W, H);

        // "hố đen" ở tâm: nở ra rồi co lại, viền tím rực
        const grow = easeOutCubic(clamp(t / 0.5, 0, 1));
        const shrink = t > 1.4 ? 1 - easeInOut(clamp((t - 1.4) / 1.3, 0, 1)) : 1;
        const Rv = unit * (0.9 + 0.75 * grow) * shrink;
        if (Rv > 2) {
          sphere(M.x, M.y, Rv, now, shrink);
        }

        for (let k = 0; k < 3; k++) {
          const f = clamp((t - 0.05 * k) / (1.1 + 0.15 * k), 0, 1);
          if (f > 0 && f < 1) refractRing(M.x, M.y, unit * 0.8 + maxR * easeOutCubic(f) * (1 - 0.12 * k), unit * 0.55 * (1 - f), 1.12, 0.9 * (1 - f));
        }
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        // chớp sáng
        if (t < 0.18) {
          ctx.globalAlpha = 0.6 * (1 - t / 0.18);
          ctx.fillStyle = "rgb(240,225,255)";
          ctx.fillRect(0, 0, W, H);
        }
        // 3 vòng sóng xung kích với độ trễ khác nhau
        for (let k = 0; k < 3; k++) {
          const f = clamp((t - 0.05 * k) / (1.1 + 0.15 * k), 0, 1);
          if (f <= 0 || f >= 1) continue;
          const rr = unit * 0.8 + maxR * easeOutCubic(f) * (1 - 0.12 * k);
          ctx.globalAlpha = (1 - f) * 0.9;
          ctx.strokeStyle = "hsl(280,100%,82%)";
          ctx.lineWidth = Math.max(2, unit * (0.3 - 0.07 * k) * (1 - f));
          ctx.beginPath();
          ctx.arc(M.x, M.y, rr, 0, 6.283);
          ctx.stroke();
          ctx.strokeStyle = "rgb(255,255,255)";
          ctx.lineWidth = Math.max(1, unit * 0.05 * (1 - f));
          ctx.stroke();
        }
        // vệt sáng ngang kiểu ống kính điện ảnh + cột sáng dọc
        const fs = clamp(t / 1.2, 0, 1);
        if (fs < 1) {
          const hh = unit * (0.5 + 0.4 * fs) * (1 - fs);
          ctx.globalAlpha = 0.95 * (1 - fs);
          ctx.drawImage(streak, M.x - W, M.y - hh / 2, 2 * W, Math.max(2, hh));
        }
        // mảnh vụn văng ra có vệt đuôi
        ctx.lineCap = "round";
        ctx.lineWidth = Math.max(1.5, unit * 0.03);
        for (const d of debris) {
          d.age += dt;
          if (d.age >= d.life) continue;
          d.x += d.vx * dt; d.y += d.vy * dt;
          d.vx *= Math.pow(0.35, dt); d.vy *= Math.pow(0.35, dt);
          ctx.globalAlpha = 1 - d.age / d.life;
          ctx.strokeStyle = `hsl(${d.hue},100%,80%)`;
          ctx.beginPath();
          ctx.moveTo(d.x - d.vx * 0.05, d.y - d.vy * 0.05);
          ctx.lineTo(d.x, d.y);
          ctx.stroke();
        }
        ctx.restore();
      }
    }
  };
}

/* ===================== 6d) VÔ HẠN (Infinity): lá chắn quanh tay - 5 ngón ===================== */
function createInfinity() {
  const dot = makeGlowSprite(32, [[0, "rgba(255,255,255,1)"], [1, "rgba(120,180,255,0)"]]);
  let power = 0, active = false, info = null;

  function hexPath(hx, hy, s) {
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const a = Math.PI / 6 + (i * Math.PI) / 3;
      const px = hx + Math.cos(a) * s, py = hy + Math.sin(a) * s;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    }
    ctx.closePath();
  }

  return {
    setHand(i) { if (i) info = i; },
    setActive(on) { active = on; },
    get power() { return power; },
    reset() { power = 0; active = false; info = null; },

    draw(now, dt) {
      power = active ? Math.min(1, power + dt / 0.6) : Math.max(0, power - dt * 2);
      if (power <= 0.01 || !info) return;
      const u = info.palmSize, cx = info.center.x, cy = info.center.y;
      const R = u * (1.25 + 0.04 * Math.sin(now / 300)) * easeOutCubic(power);
      const t = now / 1000;

      lens(cx, cy, R, 1.14, 0.9 * power);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // thân cầu kính: trong suốt ở giữa, sáng dần ra rìa
      const g = ctx.createRadialGradient(cx, cy, R * 0.35, cx, cy, R);
      g.addColorStop(0, "rgba(110,170,255,0.03)");
      g.addColorStop(0.8, `rgba(120,185,255,${0.05 * power})`);
      g.addColorStop(1, `rgba(160,215,255,${0.2 * power})`);
      ctx.globalAlpha = 1;
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, 6.283);
      ctx.fill();

      // lưới tổ ong, sáng lên theo sóng gợn lan ra từ tâm
      ctx.save();
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, 6.283);
      ctx.clip();
      const s = R * 0.3, w = Math.sqrt(3) * s, n = Math.ceil(R / s) + 1;
      const rr = R * ((t % 1.4) / 1.4) * 1.15;
      ctx.lineWidth = Math.max(1, u * 0.018);
      for (let row = -n; row <= n; row++) {
        for (let col = -n; col <= n; col++) {
          const hx = cx + (col + (row & 1 ? 0.5 : 0)) * w, hy = cy + row * 1.5 * s;
          const d = Math.hypot(hx - cx, hy - cy);
          if (d > R + s) continue;
          const a = 0.07 + 0.6 * Math.exp(-Math.pow((d - rr) / (R * 0.16), 2));
          ctx.strokeStyle = `hsla(205,100%,82%,${a * power})`;
          hexPath(hx, hy, s * 0.92);
          ctx.stroke();
        }
      }
      ctx.restore();

      // viền kính: quầng mờ + nét sáng + vệt phản chiếu
      ctx.strokeStyle = `hsla(205,100%,80%,${0.18 * power})`;
      ctx.lineWidth = Math.max(3, u * 0.12);
      ctx.beginPath();
      ctx.arc(cx, cy, R, 0, 6.283);
      ctx.stroke();
      ctx.strokeStyle = `hsla(205,100%,88%,${0.85 * power})`;
      ctx.lineWidth = Math.max(1.5, u * 0.03);
      ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${0.7 * power})`;
      ctx.lineWidth = Math.max(2, u * 0.05);
      ctx.lineCap = "round";
      ctx.beginPath();
      ctx.arc(cx, cy, R * 0.93, Math.PI * 1.08, Math.PI * 1.42);
      ctx.stroke();

      // đốm sáng bay quanh lá chắn
      for (let i = 0; i < 9; i++) {
        const a = t * (0.5 + (i % 3) * 0.2) + i * 0.7;
        const dr = R * (1.0 + 0.12 * Math.sin(t * 2 + i));
        drawSprite(dot, cx + Math.cos(a) * dr, cy + Math.sin(a) * dr, u * 0.07, 0.8 * power);
      }
      ctx.restore();
    }
  };
}

/* ===================== 6e) VÔ LƯỢNG KHÔNG XỨ (Domain Expansion): vắt chéo ngón ===================== */
function createDomain(hooks) {
  const D = SKILL.DOMAIN_SECONDS;
  const CHARS = Array.from("無量空処0123456789ABCDEF∞◇アイウエオカキクケコ01");
  const halo = makeGlowSprite(128, [
    [0, "rgba(190,235,255,0.95)"], [0.35, "rgba(80,160,255,0.4)"], [1, "rgba(0,60,200,0)"]
  ]);
  const coreS = makeLightSprite(128, [120, 180, 255], 0.1);
  const neb1 = makeGlowSprite(256, [
    [0, "rgba(120,90,255,0.6)"], [0.5, "rgba(70,60,230,0.22)"], [1, "rgba(20,20,120,0)"]
  ]);
  const neb2 = makeGlowSprite(256, [
    [0, "rgba(40,180,255,0.55)"], [0.5, "rgba(30,110,230,0.2)"], [1, "rgba(10,40,140,0)"]
  ]);

  let active = false, start = 0, opened = false, hand = null;
  let stars = [], cols = [], streaks = [], nextGlitch = 0, glitchUntil = 0, endFlash = 0, openFlash = 0;

  function init() {
    stars = [];
    for (let i = 0; i < 320; i++) {
      stars.push({ a: rand(0, 6.283), z: rand(0.05, 1), hue: Math.random() < 0.65 ? rand(185, 215) : rand(260, 300), sp: rand(0.6, 1.5) });
    }
    streaks = [];
    for (let i = 0; i < 20; i++) streaks.push({ a: rand(0, 6.283), off: rand(0, 1) });
    const colW = Math.max(30, canvas.width / 13);
    cols = [];
    for (let i = 0; i < Math.ceil(canvas.width / colW); i++) {
      cols.push({ y: rand(-canvas.height, 0), speed: rand(180, 420) * (canvas.height / 1000), len: 8 + Math.floor(rand(0, 8)) });
    }
    cols.colW = colW;
  }

  return {
    get active() { return active; },
    setHand(i) { if (i) hand = i; },
    start(now, info) {
      if (active) return false;
      active = true; start = now; opened = false; hand = info || hand;
      init();
      return true;
    },
    reset() { active = false; endFlash = 0; openFlash = 0; opened = false; },

    draw(now, dt) {
      const W = canvas.width, H = canvas.height;

      if (endFlash > 0 || openFlash > 0) {
        ctx.save();
        ctx.globalCompositeOperation = "lighter";
        ctx.globalAlpha = Math.max(endFlash, openFlash);
        ctx.fillStyle = "rgb(255,255,255)";
        ctx.fillRect(0, 0, W, H);
        ctx.restore();
        endFlash = Math.max(0, endFlash - dt * 2);
        openFlash = Math.max(0, openFlash - dt * 2.2);
      }
      if (!active) return;

      const t = (now - start) / 1000;
      const hx = hand ? hand.center.x : W / 2, hy = hand ? hand.center.y : H / 2;
      const u = hand ? hand.palmSize : Math.min(W, H) * 0.2;

      if (t >= D) { active = false; endFlash = 1; hooks.onEnd(now); return; }

      // ---- giai đoạn tụ lực (0 - 0.8 giây): năng lượng dồn về bàn tay ----
      if (t < 0.8) {
        const k = t / 0.8;
        ctx.save();
        ctx.fillStyle = `rgba(0,5,25,${0.55 * k})`;
        ctx.fillRect(0, 0, W, H);
        ctx.globalCompositeOperation = "lighter";
        ctx.lineCap = "round";
        for (const s of streaks) {
          const d = (1 - Math.pow(k, 1.4)) * Math.max(W, H) * 0.7 * (0.5 + 0.5 * s.off) + u * 0.3;
          const len = Math.max(W, H) * 0.12 * (0.3 + k);
          const x1 = hx + Math.cos(s.a) * d, y1 = hy + Math.sin(s.a) * d;
          const x2 = hx + Math.cos(s.a) * (d + len), y2 = hy + Math.sin(s.a) * (d + len);
          const lg = ctx.createLinearGradient(x1, y1, x2, y2);
          lg.addColorStop(0, `rgba(235,250,255,${1.0 * k})`);
          lg.addColorStop(1, "rgba(120,190,255,0)");
          ctx.strokeStyle = lg;
          ctx.lineWidth = Math.max(2, W * 0.006);
          ctx.beginPath();
          ctx.moveTo(x1, y1);
          ctx.lineTo(x2, y2);
          ctx.stroke();
        }
        ctx.strokeStyle = "rgb(210,235,255)";
        for (let i = 0; i < 3; i++) {
          const f = (k * 1.6 + i / 3) % 1;
          ctx.globalAlpha = (1 - f) * 0.95;
          ctx.lineWidth = Math.max(2, u * 0.08 * (1 - f) + 1.5);
          ctx.beginPath();
          ctx.arc(hx, hy, u * (4 - 3.4 * f), 0, 6.283);
          ctx.stroke();
        }
        drawSprite(coreS, hx, hy, u * (0.8 + 3 * k), 0.7 * k);
        if (k > 0.7) {
          ctx.globalAlpha = ((k - 0.7) / 0.3) * 0.9;
          ctx.fillStyle = "rgb(255,255,255)";
          ctx.fillRect(0, 0, W, H);
        }
        ctx.restore();
        return;
      }

      // ---- chớp mở lãnh địa ----
      if (!opened) { opened = true; openFlash = 1; hooks.onOpen(); }
      const k = easeOutCubic(clamp((t - 0.8) / 0.7, 0, 1));
      const c = clamp((t - (D - 1)) / 1, 0, 1); // 0 -> 1 ở giây cuối: lãnh địa sụp lại
      const vis = k * (1 - c * 0.5);
      const cx = W / 2, cy = H / 2, maxR = Math.hypot(W, H) * 0.6;

      // 1) phủ tối kiểu vũ trụ, chừa vùng sáng quanh bàn tay
      const bg = ctx.createRadialGradient(hx, hy, u * 1.2, hx, hy, Math.max(W, H) * 0.9);
      bg.addColorStop(0, "rgba(5,10,40,0)");
      bg.addColorStop(0.3, `rgba(4,6,30,${0.78 * k})`);
      bg.addColorStop(1, `rgba(2,3,15,${0.96 * k})`);
      ctx.globalAlpha = 1;
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, W, H);

      ctx.save();
      ctx.globalCompositeOperation = "lighter";

      // 2) tinh vân trôi chậm
      drawSprite(neb1, W * (0.3 + 0.12 * Math.sin(t * 0.35)), H * (0.3 + 0.06 * Math.cos(t * 0.3)), W * 1.1, 0.7 * vis);
      drawSprite(neb2, W * (0.72 + 0.1 * Math.cos(t * 0.28)), H * (0.72 + 0.05 * Math.sin(t * 0.4)), W * 1.0, 0.6 * vis);

      // 3) tia sáng tỏa ra từ tâm + lõi sáng
      ctx.globalAlpha = 1;
      for (let i = 0; i < 14; i++) {
        const a = now / 2500 + i * (6.283 / 14);
        const L = Math.max(W, H);
        ctx.fillStyle = `rgba(160,210,255,${0.07 * vis})`;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.lineTo(cx + Math.cos(a - 0.03) * L, cy + Math.sin(a - 0.03) * L);
        ctx.lineTo(cx + Math.cos(a + 0.03) * L, cy + Math.sin(a + 0.03) * L);
        ctx.closePath();
        ctx.fill();
      }
      drawSprite(coreS, cx, cy, W * 0.16 * (0.92 + 0.08 * Math.sin(now / 120)), 0.65 * vis);

      // 4) đường hầm sao: vệt sáng lao từ tâm ra rìa (giây cuối thì hút ngược vào)
      const dir = c > 0.05 ? -1 : 1;
      ctx.lineCap = "round";
      const nStars = perf.low ? 160 : stars.length;
      for (let si = 0; si < nStars; si++) {
        const s = stars[si];
        const dz = dt * 0.55 * s.sp * dir;
        s.z -= dz;
        if (s.z <= 0.02) s.z = 1;
        if (s.z > 1) s.z = 0.05;
        const r0 = (maxR * 0.03) / (s.z + dz), r1 = (maxR * 0.03) / s.z;
        if (r1 > maxR * 1.2) { s.z = 1; continue; }
        const ca = Math.cos(s.a), sa = Math.sin(s.a);
        ctx.strokeStyle = `hsla(${s.hue},100%,82%,${Math.min(1, (1 - s.z) * 1.6 + 0.12) * vis})`;
        ctx.lineWidth = 0.7 + 2.8 * (1 - s.z);
        ctx.beginPath();
        ctx.moveTo(cx + ca * r0, cy + sa * r0);
        ctx.lineTo(cx + ca * r1, cy + sa * r1);
        ctx.stroke();
      }

      // 5) vòng HUD xoay + vòng vạch chia
      ctx.lineWidth = Math.max(1.5, W * 0.004);
      [[0.22, 0.6, 8], [0.3, -0.4, 14], [0.4, 0.25, 20]].forEach(([rr, spd, gap], i) => {
        ctx.setLineDash([gap, gap * 1.8]);
        ctx.lineDashOffset = -now * 0.02 * spd * 10;
        ctx.strokeStyle = `hsla(${195 + i * 25},100%,75%,${0.55 * vis})`;
        ctx.beginPath();
        ctx.arc(cx, cy, W * rr * (1 - c * 0.7), 0, 6.283);
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(200,230,255,${0.45 * vis})`;
      ctx.lineWidth = Math.max(1, W * 0.003);
      ctx.beginPath();
      for (let i = 0; i < 90; i++) {
        const a = i * (6.283 / 90) + now / 4000;
        const r1 = W * 0.34 * (1 - c * 0.7), r2 = r1 + (i % 5 === 0 ? W * 0.03 : W * 0.014);
        ctx.moveTo(cx + Math.cos(a) * r1, cy + Math.sin(a) * r1);
        ctx.lineTo(cx + Math.cos(a) * r2, cy + Math.sin(a) * r2);
      }
      ctx.stroke();

      // 6) vầng sáng quanh bàn tay
      drawSprite(halo, hx, hy, u * 2.8, 0.85 * vis);
      ctx.restore();

      // 7) mưa ký tự (chữ, số) chạy xuống - vẽ lật lại cho đọc đúng chiều
      drawUnmirrored(() => {
        ctx.globalCompositeOperation = "lighter";
        const colW = cols.colW, lineH = colW * 0.8;
        ctx.font = `bold ${lineH}px monospace`;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        cols.forEach((col, i) => {
          if (perf.low && i % 2) return;
          col.y += col.speed * dt;
          if (col.y - col.len * lineH > H) { col.y = rand(-H * 0.3, 0); col.speed = rand(180, 420) * (H / 1000); }
          const hue = i % 3 === 0 ? 300 : 190;
          for (let j = 0; j < col.len; j++) {
            const y = col.y - j * lineH;
            if (y < -lineH || y > H + lineH) continue;
            const ch = CHARS[(Math.floor(now / 90) + i * 7 + j * 3) % CHARS.length];
            const a = (1 - j / col.len) * 0.75 * vis;
            ctx.fillStyle = j === 0 ? `rgba(235,255,255,${a})` : `hsla(${hue},100%,70%,${a * 0.8})`;
            ctx.fillText(ch, i * colW + colW / 2, y);
          }
        });
      });

      // 8) nhiễu hình: vài dải camera bị lệch ngang
      if (now > nextGlitch) { glitchUntil = now + 120; nextGlitch = now + rand(300, 800); }
      if (now < glitchUntil) {
        for (let i = 0; i < 4; i++) {
          const y = rand(0, H - 60), h = rand(12, 50), dx = rand(-0.06, 0.06) * W;
          ctx.save();
          ctx.globalCompositeOperation = "screen";
          ctx.globalAlpha = 0.4 * k;
          ctx.drawImage(video, 0, y, W, h, dx, y, W, h);
          ctx.globalCompositeOperation = "lighter";
          ctx.globalAlpha = 0.8 * k;
          ctx.fillStyle = Math.random() < 0.5 ? "rgb(80,220,255)" : "rgb(255,80,200)";
          ctx.fillRect(0, y, W, Math.max(2, W * 0.004));
          ctx.restore();
        }
      }

      // 9) giây cuối: màn hình khép lại như mống mắt
      if (c > 0) {
        ctx.save();
        ctx.fillStyle = `rgba(0,0,0,${0.95 * c})`;
        ctx.beginPath();
        ctx.rect(0, 0, W, H);
        ctx.arc(cx, cy, Math.max(1, maxR * (1 - c)), 0, 6.283, true);
        ctx.fill("evenodd");
        ctx.restore();
      }
    }
  };
}


/* ===================== 6g) NỔ (kích nổ quả cầu, Hắc Thiểm cực đại) ===================== */
function createBlast() {
  const white = makeLightSprite(128, [255, 255, 255], 0.1);
  const fire = { red: makeLightSprite(128, [255, 50, 40], 0.1), blue: makeLightSprite(128, [60, 150, 255], 0.1), purple: makeLightSprite(128, [160, 80, 255], 0.12) };
  let list = [];
  return {
    get count() { return list.length; },
    reset() { list = []; },
    add(x, y, r, hue, now, big = false, small = false) {
      const sparks = [];
      const n = small ? 14 : big ? 150 : 70;
      for (let i = 0; i < n; i++) {
        const a = rand(0, 6.283), sp = r * rand(2, big ? 8 : 6);
        sparks.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, age: 0, life: rand(0.5, 1.2), hue: hue + rand(-15, 15) });
      }
      list.push({ x, y, r, hue, start: now, sparks, big });
    },
    draw(now, dt) {
      if (!list.length) return;
      for (const e of list) {
        const f = (now - e.start) / 700;
        if (f > 0 && f < 1) refractRing(e.x, e.y, e.r * (1 + 4 * easeOutCubic(f)), e.r * 0.8 * (1 - f), 1.12, 0.9 * (1 - f));
      }
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.lineCap = "round";
      const drag = Math.pow(0.15, dt);
      for (const e of list) {
        const t = (now - e.start) / 1000;
        if (t < 0.2) {
          drawSprite(white, e.x, e.y, e.r * (2 + t * 14), 1 - t / 0.2);
          if (e.big) { ctx.globalAlpha = 0.35 * (1 - t / 0.2); ctx.fillStyle = "rgb(255,235,235)"; ctx.fillRect(0, 0, canvas.width, canvas.height); }
        }
        // quả cầu lửa màu theo chiêu, nở ra rồi tắt dần
        if (t < 0.6) drawSprite(fire[e.hue < 40 || e.hue > 330 ? "red" : e.hue > 250 ? "purple" : "blue"], e.x, e.y, e.r * (2 + 3 * easeOutCubic(t / 0.6)), 0.85 * (1 - t / 0.6));
        const f = t / 0.7;
        if (f < 1) {
          ctx.globalAlpha = 1 - f;
          ctx.strokeStyle = `hsl(${e.hue},100%,75%)`;
          ctx.lineWidth = Math.max(2, e.r * 0.18 * (1 - f));
          ctx.beginPath();
          ctx.arc(e.x, e.y, e.r * (1 + 4 * easeOutCubic(f)), 0, 6.283);
          ctx.stroke();
        }
        for (const s of e.sparks) {
          s.age += dt;
          if (s.age >= s.life) continue;
          s.vx *= drag; s.vy *= drag;
          s.x += s.vx * dt; s.y += s.vy * dt;
          strokeBolt([{ x: s.x - s.vx * 0.04, y: s.y - s.vy * 0.04 }, { x: s.x, y: s.y }], s.hue, Math.max(1.5, e.r * 0.05), 1 - s.age / s.life);
        }
      }
      ctx.restore();
      list = list.filter((e) => now - e.start < 1500);
    }
  };
}

/* ===================== 6h) HẮC THIỂM (Black Flash): tia sét đen đỏ - 3 ngón ===================== */
// Tia sét đen viền đỏ: nét đen dày bên dưới, nét đỏ rực, lõi trắng mảnh
function strokeBlackBolt(pts, w, alpha) {
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
  };
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.save();
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 0.85 * alpha;
  ctx.strokeStyle = "#000";
  ctx.lineWidth = w * 5;
  path(); ctx.stroke();
  ctx.restore();
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = alpha;
  ctx.strokeStyle = "hsl(354,100%,52%)";
  ctx.lineWidth = w * 2.2;
  path(); ctx.stroke();
  ctx.strokeStyle = "rgb(255,232,232)";
  ctx.lineWidth = Math.max(1, w * 0.8);
  path(); ctx.stroke();
  ctx.restore();
}

function createBlackFlash(hooks) {
  const dark = makeGlowSprite(128, [[0, "rgba(0,0,0,0.9)"], [0.5, "rgba(18,0,6,0.55)"], [1, "rgba(0,0,0,0)"]]);
  const red = makeLightSprite(128, [255, 30, 60], 0.12);
  let power = 0, active = false, info = null, nextStrike = 0, strikeAt = -1;
  const TIPS = [4, 8, 12, 16, 20];

  return {
    setHand(i) { if (i) info = i; },
    setActive(on) { active = on; },
    get power() { return power; },
    reset() { power = 0; active = false; info = null; strikeAt = -1; },

    draw(now, dt) {
      power = active ? Math.min(1, power + dt / 0.35) : Math.max(0, power - dt * 3);
      if (power <= 0.01 || !info) return;
      const u = info.palmSize, cx = info.center.x, cy = info.center.y, p = info.points;
      // mỗi 0,9 - 1,5 giây có một "nhát" Hắc Thiểm mạnh
      if (active && now > nextStrike) { nextStrike = now + rand(900, 1500); strikeAt = now; hooks.onStrike(info); }
      const st = strikeAt > 0 ? (now - strikeAt) / 1000 : 9;
      const striking = st < 0.28;

      ctx.globalAlpha = 1;
      drawSprite(dark, cx, cy, u * 3.2, 0.85 * power);          // bóng tối quanh tay
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      drawSprite(red, cx, cy, u * (striking ? 2.6 : 1.7), (striking ? 0.9 : 0.5) * power);
      ctx.restore();

      const w = Math.max(1.5, u * 0.025);
      const n = striking ? 16 : 5;
      for (let i = 0; i < n; i++) {
        const tip = p[TIPS[i % 5]];
        const a = rand(0, 6.283), len = u * (striking ? rand(0.8, 2.0) : rand(0.3, 0.8));
        strokeBlackBolt(boltPoints(tip.x, tip.y, tip.x + Math.cos(a) * len, tip.y + Math.sin(a) * len, 6, len * 0.16), w, power * (striking ? 1 : 0.85));
      }
      if (striking) {
        // vệt sét lớn xuyên qua bàn tay
        const a = rand(0, 6.283), L = u * 2.8;
        strokeBlackBolt(boltPoints(cx - Math.cos(a) * L, cy - Math.sin(a) * L, cx + Math.cos(a) * L, cy + Math.sin(a) * L, 12, L * 0.12), w * 1.6, power);
      }
    }
  };
}

function createBlackBurst(hooks) {
  const red = makeLightSprite(128, [255, 30, 60], 0.12);
  let active = false, start = 0, cooldownUntil = 0, unit = 80, rays = [];
  const M = { x: 0, y: 0 };
  return {
    get active() { return active; },
    reset() { active = false; },
    trigger(now, x, y, u) {
      if (active || now < cooldownUntil) return false;
      active = true; start = now; M.x = x; M.y = y; unit = u;
      rays = Array.from({ length: 26 }, (_, i) => ({ a: (i / 26) * 6.283 + rand(-0.1, 0.1), len: u * rand(3, 9) }));
      hooks.onFire(x, y, u, now);
      return true;
    },
    draw(now, dt) {
      if (!active) return;
      const t = (now - start) / 1000;
      if (t > 1.8) { active = false; cooldownUntil = now + 3000; return; }
      const W = canvas.width, H = canvas.height;
      // màn hình tối sầm sau cú nổ rồi sáng dần lại
      const dark = t < 0.1 ? 0 : t < 0.35 ? 0.9 : Math.max(0, 0.9 * (1 - (t - 0.35) / 1.45));
      if (dark > 0.01) { ctx.globalAlpha = 1; ctx.fillStyle = `rgba(0,0,0,${dark})`; ctx.fillRect(0, 0, W, H); }
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      if (t < 0.12) { ctx.globalAlpha = 1 - t / 0.12; ctx.fillStyle = "rgb(255,255,255)"; ctx.fillRect(0, 0, W, H); }
      drawSprite(red, M.x, M.y, unit * (2 + 5 * Math.min(t, 0.6)), 0.8 * (1 - t / 1.8));
      ctx.restore();
      if (t > 0.08 && t < 1.3) {
        const k = 1 - (t - 0.08) / 1.22;
        for (const r of rays) strokeBlackBolt(boltPoints(M.x, M.y, M.x + Math.cos(r.a) * r.len, M.y + Math.sin(r.a) * r.len, 10, r.len * 0.05), Math.max(2, unit * 0.045), k);
      }
    }
  };
}

/* ===================== 6i) PHẢN CHUYỂN (hồi phục): ánh sáng dịu - 4 ngón ===================== */
function createHeal() {
  const glow = makeLightSprite(128, [120, 255, 200], 0.12);
  const dot = makeGlowSprite(32, [[0, "rgba(225,255,242,0.95)"], [0.35, "rgba(130,255,205,0.55)"], [1, "rgba(80,230,180,0)"]]);
  let power = 0, active = false, info = null, parts = [], acc = 0, rings = [], ringAcc = 0;

  return {
    setHand(i) { if (i) info = i; },
    setActive(on) { active = on; },
    get power() { return power; },
    reset() { power = 0; active = false; info = null; parts = []; rings = []; },

    draw(now, dt) {
      power = active ? Math.min(1, power + dt / 0.8) : Math.max(0, power - dt * 2);
      if (power <= 0.01 || !info) return;
      const u = info.palmSize, cx = info.center.x, cy = info.center.y;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const breathe = 0.9 + 0.1 * Math.sin(now / 420);
      drawSprite(glow, cx, cy, u * 2.6 * breathe, 0.32 * power);
      drawSprite(glow, cx, cy, u * 1.0, 0.45 * power);

      // vòng sáng lan ra chậm rãi
      ringAcc += dt;
      if (ringAcc > 0.9) { ringAcc = 0; rings.push({ age: 0 }); }
      ctx.lineWidth = Math.max(1.5, u * 0.04);
      for (const g of rings) {
        g.age += dt;
        const f = g.age / 1.6;
        if (f >= 1) continue;
        ctx.globalAlpha = (1 - f) * 0.7 * power;
        ctx.strokeStyle = "hsl(160,100%,82%)";
        ctx.beginPath();
        ctx.arc(cx, cy, u * (0.5 + 1.8 * easeOutCubic(f)), 0, 6.283);
        ctx.stroke();
      }
      rings = rings.filter((g) => g.age < 1.6);

      // hạt sáng nhỏ bay xoáy vào lòng bàn tay, thỉnh thoảng lấp lánh hình sao
      acc += 20 * dt;
      while (acc >= 1) { acc--; parts.push({ a: rand(0, 6.283), d: u * rand(1.6, 2.8), s: rand(0.03, 0.065), tw: rand(0, 6.283) }); }
      for (const p of parts) {
        p.a += dt * 1.4;
        p.d -= dt * (u * 0.55 + p.d * 0.35);
      }
      parts = parts.filter((p) => p.d > u * 0.15);
      for (const p of parts) {
        const x = cx + Math.cos(p.a) * p.d, y = cy + Math.sin(p.a) * p.d;
        drawSprite(dot, x, y, u * p.s * 2.0, 0.65 * power);
        const tw = Math.max(0, Math.sin(now / 160 + p.tw));
        if (tw > 0.85) {
          ctx.globalAlpha = (tw - 0.85) * 6 * power;
          ctx.strokeStyle = "rgb(230,255,245)";
          ctx.lineWidth = Math.max(1, u * 0.012);
          const l = u * 0.1;
          ctx.beginPath();
          ctx.moveTo(x - l, y); ctx.lineTo(x + l, y);
          ctx.moveTo(x, y - l); ctx.lineTo(x, y + l);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  };
}

/* ===================== 6j) CHÚ LỰC DÂNG TRÀO: hai tay mở chụm lại ===================== */
function createSurge() {
  const glow = makeLightSprite(128, [150, 200, 255], 0.1);
  let level = 0;
  return {
    get level() { return level; },
    reset() { level = 0; },
    draw(now, dt, target, geo) {
      level = lerp(level, target, Math.min(1, dt * 3));
      if (level < 0.03 || !geo) return;
      const { x, y, R } = geo;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      const pulse = 1 + 0.08 * Math.sin(now / 110);
      drawSprite(glow, x, y, R * 3.0 * pulse, 0.5 * level);

      // tia sáng xoay tỏa ra
      const L = Math.max(canvas.width, canvas.height);
      ctx.globalAlpha = 1;
      for (let i = 0; i < 10; i++) {
        const a = now / 3000 + i * (6.283 / 10);
        ctx.fillStyle = `rgba(170,215,255,${0.12 * level})`;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + Math.cos(a - 0.04) * L, y + Math.sin(a - 0.04) * L);
        ctx.lineTo(x + Math.cos(a + 0.04) * L, y + Math.sin(a + 0.04) * L);
        ctx.closePath();
        ctx.fill();
      }
      // vòng ấn chú xoay ngược chiều nhau + vạch chia
      ctx.lineWidth = Math.max(1.5, R * 0.025);
      [[1.35, 0.5, 10], [1.7, -0.35, 16]].forEach(([k, spd, gap], i) => {
        ctx.setLineDash([gap, gap * 1.6]);
        ctx.lineDashOffset = -now * 0.02 * spd * 10;
        ctx.strokeStyle = `hsla(${200 + i * 30},100%,80%,${0.75 * level})`;
        ctx.beginPath();
        ctx.arc(x, y, R * k, 0, 6.283);
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.strokeStyle = `rgba(210,235,255,${0.6 * level})`;
      ctx.lineWidth = Math.max(1, R * 0.015);
      ctx.beginPath();
      for (let i = 0; i < 72; i++) {
        const a = i * (6.283 / 72) + now / 5000;
        const r1 = R * 1.95, r2 = r1 + (i % 6 === 0 ? R * 0.14 : R * 0.07);
        ctx.moveTo(x + Math.cos(a) * r1, y + Math.sin(a) * r1);
        ctx.lineTo(x + Math.cos(a) * r2, y + Math.sin(a) * r2);
      }
      ctx.stroke();
      // sét xanh trắng quanh quả cầu
      const w = Math.max(1.5, R * 0.03);
      for (let i = 0; i < 6; i++) {
        const a = rand(0, 6.283), r1 = R * 1.1, r2 = R * rand(1.5, 2.1);
        strokeBolt(boltPoints(x + Math.cos(a) * r1, y + Math.sin(a) * r1, x + Math.cos(a) * r2, y + Math.sin(a) * r2, 6, R * 0.1), rand(195, 230), w, 0.9 * level);
      }
      ctx.restore();
    }
  };
}

/* ===================== 6k) NỨT MÀN HÌNH ===================== */
function createCrack() {
  const flash = makeLightSprite(128, [255, 255, 255], 0.1);
  let list = [];

  // một tia nứt: các điểm nối nhau, lệch dần; đôi chỗ rẽ nhánh nhỏ
  function buildRay(x, y, ang, len, steps, canBranch) {
    const pts = [{ x, y, r: 0 }];
    const branches = [];
    let a = ang, cx = x, cy = y;
    for (let i = 1; i <= steps; i++) {
      a += rand(-0.22, 0.22);
      const seg = (len / steps) * rand(0.7, 1.3);
      cx += Math.cos(a) * seg;
      cy += Math.sin(a) * seg;
      pts.push({ x: cx, y: cy, r: 0 });
      if (canBranch && i > 2 && i < steps - 1 && Math.random() < 0.28) {
        const ba = a + (Math.random() < 0.5 ? -1 : 1) * rand(0.5, 1.0);
        branches.push(buildRay(cx, cy, ba, len * rand(0.18, 0.35), 4, false));
      }
    }
    return { pts, branches, w: rand(0.8, 1.5) };
  }
  function setR(poly, ox, oy) { poly.pts.forEach((p) => { p.r = Math.hypot(p.x - ox, p.y - oy); }); }

  // vẽ đường nứt tới khoảng cách "reach" (vết nứt lan dần từ tâm)
  function addPath(pts, reach) {
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i], q = pts[i - 1];
      if (p.r <= reach) ctx.lineTo(p.x, p.y);
      else {
        const f = clamp((reach - q.r) / Math.max(1, p.r - q.r), 0, 1);
        if (f > 0) ctx.lineTo(q.x + (p.x - q.x) * f, q.y + (p.y - q.y) * f);
        break;
      }
    }
  }

  return {
    get count() { return list.length; },
    reset() { list = []; },
    // theme: glass | black | purple; size = chiều dài vết nứt chính (px)
    add(x, y, size, now, theme = "glass", life = 4.2) {
      const n = Math.round(rand(10, 14));
      const rays = [];
      for (let i = 0; i < n; i++) {
        const ray = buildRay(x, y, (i / n) * 6.283 + rand(-0.22, 0.22), size * rand(0.7, 1.15), 11, true);
        setR(ray, x, y);
        ray.branches.forEach((b) => setR(b, x, y));
        rays.push(ray);
      }
      // vết nứt vòng (như mạng nhện) nối các tia ở cùng độ sâu
      const rings = [];
      [3, 6, 9].forEach((k) => {
        for (let i = 0; i < n; i++) {
          if (Math.random() < 0.25) continue;
          const a = rays[i].pts[k], b = rays[(i + 1) % n].pts[k];
          const m = { x: (a.x + b.x) / 2 + rand(-1, 1) * size * 0.012, y: (a.y + b.y) / 2 + rand(-1, 1) * size * 0.012, r: 0 };
          const poly = { pts: [{ ...a }, m, { ...b }] };
          setR(poly, x, y);
          rings.push(poly);
        }
      });
      // các mảnh kính hơi sáng hơn
      const shards = [];
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        shards.push({ poly: [{ x, y }, rays[i].pts[4], rays[j].pts[4]], r: rays[i].pts[4].r, alpha: rand(0.03, 0.11) });
        if (Math.random() < 0.5) shards.push({ poly: [rays[i].pts[4], rays[i].pts[8], rays[j].pts[8], rays[j].pts[4]], r: rays[i].pts[8].r, alpha: rand(0.02, 0.07) });
      }
      list.push({ x, y, size, start: now, theme, life, rays, rings, shards });
    },
    draw(now) {
      if (!list.length) return;
      const w = Math.max(1.5, canvas.width * 0.0035);
      ctx.save();
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      for (const c of list) {
        const t = (now - c.start) / 1000;
        const fade = clamp((c.life - t) / 1.2, 0, 1);
        if (fade <= 0) continue;
        const reach = c.size * 1.2 * easeOutCubic(clamp(t / 0.3, 0, 1));

        // mảnh kính sáng nhẹ
        ctx.fillStyle = "#fff";
        for (const s of c.shards) {
          if (s.r > reach) continue;
          ctx.globalAlpha = s.alpha * fade;
          ctx.beginPath();
          s.poly.forEach((p, i) => { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
          ctx.closePath();
          ctx.fill();
        }

        const groups = [
          [c.rays.map((r) => r.pts), 1],
          [c.rays.flatMap((r) => r.branches.map((b) => b.pts)).concat(c.rings.map((r) => r.pts)), 0.55]
        ];
        const hue = c.theme === "black" ? 355 : 280;
        for (const [polys, wk] of groups) {
          const lw = w * wk;
          // 1) bóng tối bên dưới
          ctx.globalAlpha = 0.55 * fade;
          ctx.strokeStyle = "#000";
          ctx.lineWidth = lw * 2.6;
          ctx.save(); ctx.translate(1.5, 1.5);
          ctx.beginPath(); polys.forEach((p) => addPath(p, reach)); ctx.stroke();
          ctx.restore();
          // 2) quầng sáng màu theo chiêu (mờ dần trong giây đầu)
          if (c.theme !== "glass") {
            ctx.save();
            ctx.globalCompositeOperation = "lighter";
            ctx.globalAlpha = (0.3 + 0.5 * clamp(1 - t / 1.2, 0, 1)) * fade;
            ctx.strokeStyle = `hsl(${hue},100%,${c.theme === "black" ? 50 : 65}%)`;
            ctx.lineWidth = lw * 4;
            ctx.beginPath(); polys.forEach((p) => addPath(p, reach)); ctx.stroke();
            ctx.restore();
          }
          // 3) nét nứt sáng
          ctx.globalAlpha = 0.92 * fade;
          ctx.strokeStyle = "rgb(255,255,255)";
          ctx.lineWidth = lw;
          ctx.beginPath(); polys.forEach((p) => addPath(p, reach)); ctx.stroke();
        }
        if (t < 0.18) {
          ctx.save();
          ctx.globalCompositeOperation = "lighter";
          drawSprite(flash, c.x, c.y, c.size * 0.3, 1 - t / 0.18);
          ctx.restore();
        }
      }
      ctx.restore();
      list = list.filter((c) => (now - c.start) / 1000 < c.life);
    }
  };
}

/* ===================== 6l) QUẢ CẦU BẮN RA, NẢY QUANH MÀN HÌNH RỒI NỔ ===================== */
function createProjectiles(hooks) {
  const sprites = {
    blue: makeLightSprite(128, [60, 150, 255], 0.1),
    red: makeLightSprite(128, [255, 60, 40], 0.1),
    purple: makeLightSprite(128, [160, 80, 255], 0.12)
  };
  const HUE = { blue: 210, red: 5, purple: 280 };
  let list = [];

  function body(p, now) {
    const left = (p.explodeAt - now) / 1000;
    const warn = left < 0.8 ? 1 + 0.25 * Math.sin(now / 35) : 1; // sắp nổ: nhấp nháy nhanh
    const r = p.r * warn;
    const sp = sprites[p.kind];
    const n = p.trail.length;
    ctx.save();
    ctx.globalCompositeOperation = "lighter";
    // vệt sáng phía sau
    for (let i = 0; i < n; i++) {
      const f = (i + 1) / n;
      drawSprite(sp, p.trail[i].x, p.trail[i].y, r * (0.5 + 0.9 * f), 0.45 * f * f);
    }
    drawSprite(sp, p.x, p.y, r * 3.4, 0.7);
    drawSprite(sp, p.x, p.y, r * 1.6, 0.95);
    ctx.lineCap = "round";
    const rot = now / 450 + p.rot;
    if (p.kind === "blue") {
      ctx.lineWidth = Math.max(1.5, r * 0.05);
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        for (let s = 0; s <= 14; s++) {
          const f = s / 14, a = rot * (1 + 0.2 * k) + k * 1.5708 + f * 4.2, rad = r * (0.15 + 0.9 * f);
          if (s) ctx.lineTo(p.x + Math.cos(a) * rad, p.y + Math.sin(a) * rad); else ctx.moveTo(p.x + Math.cos(a) * rad, p.y + Math.sin(a) * rad);
        }
        ctx.strokeStyle = `hsla(${200 + k * 6},100%,80%,0.6)`;
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, r * 1.35, r * 0.4, rot * 0.6, 0, 6.283);
      ctx.strokeStyle = "rgba(200,235,255,0.7)";
      ctx.stroke();
    } else if (p.kind === "red") {
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * 6.283 + rot, len = r * (1.3 + 0.35 * Math.sin(now / 80 + i * 2));
        const ca = Math.cos(a), sa = Math.sin(a), bw = r * 0.17;
        ctx.fillStyle = `hsla(${8 + (i % 3) * 8},100%,66%,0.8)`;
        ctx.beginPath();
        ctx.moveTo(p.x + ca * r * 0.7 - sa * bw, p.y + sa * r * 0.7 + ca * bw);
        ctx.lineTo(p.x + ca * len, p.y + sa * len);
        ctx.lineTo(p.x + ca * r * 0.7 + sa * bw, p.y + sa * r * 0.7 - ca * bw);
        ctx.closePath();
        ctx.fill();
      }
      ctx.strokeStyle = "rgba(255,200,180,0.85)";
      ctx.lineWidth = Math.max(1.5, r * 0.05);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.92, 0, 6.283);
      ctx.stroke();
    } else {
      // Tím: lõi tối, viền tím sáng, sét quanh quả cầu
      ctx.globalCompositeOperation = "source-over";
      const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
      g.addColorStop(0, "rgba(6,0,18,0.97)");
      g.addColorStop(0.72, "rgba(60,10,130,0.9)");
      g.addColorStop(0.96, "rgba(190,120,255,0.95)");
      g.addColorStop(1, "rgba(190,120,255,0)");
      ctx.fillStyle = g;
      ctx.globalAlpha = 1;
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, 6.283);
      ctx.fill();
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = "hsla(280,100%,82%,0.9)";
      ctx.lineWidth = Math.max(2, r * 0.05);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r * 0.98, 0, 6.283);
      ctx.stroke();
      const w = Math.max(1.5, r * 0.035);
      for (let i = 0; i < 7; i++) {
        const a = rand(0, 6.283), l = r * rand(0.3, 0.9);
        strokeBolt(boltPoints(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r, p.x + Math.cos(a) * (r + l), p.y + Math.sin(a) * (r + l), 5, l * 0.18), rand(265, 295), w, 0.9);
      }
    }
    ctx.restore();
  }

  return {
    get count() { return list.length; },
    reset() { list = []; },
    launch(kind, x, y, r, dx, dy, now, speedK = 1) {
      // tối đa 4 quả cùng lúc: quả cũ nhất nổ ngay
      if (list.length >= 4) hooks.onExplode(list.shift(), now);
      const W = canvas.width, H = canvas.height;
      const ang = Math.atan2(dy, dx) + rand(-0.35, 0.35);
      const sp = Math.min(W, H) * rand(0.9, 1.3) * speedK;
      list.push({
        kind, x, y, r, vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp, born: now,
        explodeAt: now + rand(2500, 6000), trail: [], rot: rand(0, 6.283), lastBounce: 0
      });
      hooks.onLaunch(kind);
    },
    draw(now, dt) {
      if (!list.length) return;
      const W = canvas.width, H = canvas.height;
      const keep = [];
      const hue = (k) => HUE[k];
      for (const p of list) {
        if (now >= p.explodeAt) { hooks.onExplode(p, now); continue; }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        let bounced = false;
        if (p.x < p.r) { p.x = p.r; p.vx = Math.abs(p.vx); bounced = true; }
        else if (p.x > W - p.r) { p.x = W - p.r; p.vx = -Math.abs(p.vx); bounced = true; }
        if (p.y < p.r) { p.y = p.r; p.vy = Math.abs(p.vy); bounced = true; }
        else if (p.y > H - p.r) { p.y = H - p.r; p.vy = -Math.abs(p.vy); bounced = true; }
        if (bounced && now - p.lastBounce > 120) { p.lastBounce = now; hooks.onBounce(p, now, hue(p.kind)); }
        p.trail.push({ x: p.x, y: p.y });
        if (p.trail.length > 14) p.trail.shift();
        keep.push(p);
        body(p, now);
      }
      list = keep;
    }
  };
}

/* ===================== 6f) HẠT TRÒN MỜ (bokeh) VÀ ÁNH SÁNG ĐẦU NGÓN ===================== */
function createBokeh() {
  const mk = (rgb) => {
    const c = document.createElement("canvas");
    c.width = c.height = 64;
    const g = c.getContext("2d");
    const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    gr.addColorStop(0, `rgba(${rgb},0.16)`);
    gr.addColorStop(0.72, `rgba(${rgb},0.26)`);
    gr.addColorStop(0.9, `rgba(${rgb},0.62)`);
    gr.addColorStop(1, `rgba(${rgb},0)`);
    g.fillStyle = gr;
    g.fillRect(0, 0, 64, 64);
    return c;
  };
  const sprites = { blue: mk("90,170,255"), red: mk("255,80,70"), white: mk("225,240,255") };
  const tipSprites = {
    blue: makeLightSprite(64, [90, 170, 255], 0.12),
    red: makeLightSprite(64, [255, 80, 60], 0.12),
    white: makeLightSprite(64, [170, 210, 255], 0.12)
  };
  let parts = [];
  const acc = { blue: 0, red: 0, white: 0 };

  return {
    reset() { parts = []; },
    // phát hạt quanh bàn tay + vẽ ánh sáng ở 5 đầu ngón (kind: blue | red | white)
    emit(info, kind, power, dt) {
      if (!info || power < 0.05) return;
      const u = info.palmSize;
      acc[kind] += 20 * power * dt;
      while (acc[kind] >= 1) {
        acc[kind]--;
        if (parts.length > 150) break;
        const a = rand(0, 6.283), rr = Math.sqrt(Math.random()) * u * 1.1;
        const tip = Math.random() < 0.4 ? [info.tip, info.mid][Math.floor(Math.random() * 2)] : null;
        parts.push({
          x: (tip ? tip.x : info.center.x) + Math.cos(a) * rr, y: (tip ? tip.y : info.center.y) + Math.sin(a) * rr,
          vx: rand(-0.15, 0.15) * u, vy: -rand(0.25, 0.7) * u, age: 0, life: rand(1.6, 2.8),
          size: u * rand(0.04, 0.13), kind, seed: Math.random() * 6.283, u
        });
      }
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      for (const i of [4, 8, 12, 16, 20]) drawSprite(tipSprites[kind], info.points[i].x, info.points[i].y, u * 0.28, 0.7 * power);
      ctx.restore();
    },
    draw(now, dt) {
      if (!parts.length) return;
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      parts = parts.filter((p) => p.age < p.life);
      for (const p of parts) {
        p.age += dt;
        p.x += (p.vx + Math.sin(p.age * 2 + p.seed) * p.u * 0.12) * dt;
        p.y += p.vy * dt;
        drawSprite(sprites[p.kind], p.x, p.y, p.size, Math.sin(Math.PI * (p.age / p.life)) * 0.7);
      }
      ctx.restore();
    }
  };
}

/* ===================== 7) CAMERA + AI + VÒNG LẶP CHÍNH ===================== */
let stream = null;
let handLandmarker = null;
let modelError = false;
let running = false;
let rafId = null;
let lastVideoTime = -1;
let lastRender = performance.now();
let lastMsg = "";
let domainCooldownUntil = 0;
let facing = "user";        // "user" = camera trước, "environment" = camera sau
let showSkeleton = true;
let soundOn = true;
let wideAngle = true;       // true = 3:4 (đủ góc nhìn của cảm biến), false = 9:16 (khung dọc kiểu TikTok)
let toolbarTimer = 0;

// 2 "ô" tay: ô 0 = tay bên TRÁI màn hình, ô 1 = tay bên PHẢI màn hình
function makeSlot() {
  return {
    tracker: createGestureTracker(),
    info: null,
    landmarks: null,
    lastX: null,
    blue: createBlueOrb(),
    red: createRedOrb(),
    inf: createInfinity(),
    black: createBlackFlash({
      onStrike: () => { invertFlash(); sfx.blackFlash(); }
    }),
    heal: createHeal()
  };
}
const slots = [makeSlot(), makeSlot()];
const bokeh = createBokeh();
const infBig = createInfinity(); // Vô Hạn toàn phần (2 tay mở)
const surge = createSurge();
const blast = createBlast();
const crack = createCrack();
const projectiles = createProjectiles({
  onLaunch: () => sfx.launch(),
  onBounce: (p, now, hue) => { blast.add(p.x, p.y, p.r * 0.35, hue, now, false, true); sfx.bounce(); },
  onExplode: (p, now) => {
    if (p.kind === "purple") { if (purple.phase === "flying") purple.fireAt(now, p.x, p.y); return; }
    blast.add(p.x, p.y, p.r * 1.5, p.kind === "red" ? 5 : 210, now);
    sfx.detonate();
    shakeScreen();
  }
});
const burst = createBlackBurst({
  onFire: (x, y, u, now) => {
    blast.add(x, y, u * 0.9, 355, now, true);
    shakeScreen();
    showCaption("黒閃", "Hắc Thiểm cực đại", 2.6, "black");
    sfx.blackBurst();
  }
});
let bigGeo = null, surgeTarget = 0, bothFivePrev = false, surgeOn = false;

const domain = createDomain({
  onOpen: () => {
    invertFlash();
    shakeScreen();
    showCaption("領域展開\n無量空処", "Vô Lượng Không Xứ", 4.5, "void");
  },
  onEnd: (now) => {
    domainCooldownUntil = now + SKILL.DOMAIN_COOLDOWN * 1000;
    sfx.domainEnd();
  }
});
const purple = createPurple({
  onMerge: () => sfx.purple(),
  // quả cầu Tím khổng lồ được bắn ra theo hướng ngẫu nhiên
  onLaunch: (x, y, r, now) => {
    const a = rand(0, 6.283);
    projectiles.launch("purple", x, y, r, Math.cos(a), Math.sin(a), now, 0.9);
  },
  // quả cầu Tím nổ: vụ nổ mạnh + nứt màn hình
  onFire: (x, y, u, now) => {
    shakeScreen();
    showCaption("茈", "Tím — Hollow Purple", 3, "purple");
    crack.add(x, y, Math.hypot(canvas.width, canvas.height) * 0.6, now, "purple", 5);
    blast.add(x, y, u * 1.4, 280, now, true);
    sfx.purpleBoom();
  }
});
const hud = { kind: "loading", state: "" };
let detFps = 0, detCount = 0, detStamp = performance.now();
const FINGER_NAMES = ["Cái", "Trỏ", "Giữa", "Nhẫn", "Út"];

function setStatus(kind) { hud.kind = kind; } // loading | waiting | detected | error
function setMessage(text) {
  hud.state = text;
  lastMsg = text;
}

function stateMessage() {
  const st = slots.map((s) => s.tracker.stable);
  const both = slots[0].info && slots[1].info;
  let msg;
  if (domain.active) msg = "Vô Lượng Không Xứ đang mở...";
  else if (burst.active) msg = "Hắc Thiểm cực đại!";
  else if (purple.phase === "merge") msg = "Hai quả cầu đang gộp thành Tím khổng lồ...";
  else if (purple.phase === "hold") msg = "Tím khổng lồ → nắm tay để bắn (sẽ tự bắn sau vài giây)";
  else if (purple.phase === "flying") msg = "Quả cầu Tím đang nảy quanh màn hình... sắp nổ!";
  else if (purple.busy) msg = "Hollow Purple!";
  else if (projectiles.count > 0 && !st.includes("one") && !st.includes("two")) msg = "Quả cầu đang nảy quanh màn hình... sẽ nổ bất ngờ!";
  else if (surge.level > 0.5) msg = "Chú lực dâng trào! Mọi hiệu ứng đang mạnh hơn";
  else if (both && st[0] === "five" && st[1] === "five") msg = "10 ngón → Vô Hạn toàn phần · chụm hai tay lại để dâng chú lực";
  else if (both && st[0] === "fist" && st[1] === "fist") msg = "Hai nắm tay → cho chúng chạm nhau để tung Hắc Thiểm cực đại";
  else if (st.includes("one") && st.includes("two")) msg = "Xanh + Đỏ → hai quả cầu sẽ tự gộp thành Tím khổng lồ";
  else if (st.includes("cross")) msg = "Giữ vắt chéo ngón → mở Vô Lượng Không Xứ";
  else if (st.includes("one")) msg = "Xanh (Lapse): lực hút → nắm tay để bắn quả cầu, hoặc thêm tay Đỏ để thành Tím";
  else if (st.includes("two")) msg = "Đỏ (Reversal): lực đẩy → nắm tay để bắn quả cầu, hoặc thêm tay Xanh để thành Tím";
  else if (st.includes("three")) msg = "Hắc Thiểm: sét đen đỏ → nắm tay để đấm vỡ màn hình";
  else if (st.includes("four")) msg = "Phản Chuyển: ánh sáng hồi phục";
  else if (st.includes("five")) msg = "Vô Hạn: lá chắn quanh bàn tay → mở cả hai tay để thành Vô Hạn toàn phần";
  else msg = "Chờ bàn tay → giơ 1 đến 5 ngón, vắt chéo ngón, hoặc dùng cả hai tay";
  if (msg !== lastMsg) setMessage(msg);
}

// Danh sách phần code đang thật sự chạy (hiện trên bảng thông tin)
function activeCode() {
  const c = ["HandLandmarker(2 tay)", "analyzeHand"];
  if (slots.some((s) => s.blue.power > 0.05)) c.push("createBlueOrb", "lens");
  if (slots.some((s) => s.red.power > 0.05)) c.push("createRedOrb", "refractRing");
  if (slots.some((s) => s.inf.power > 0.05)) c.push("createInfinity");
  if (slots.some((x) => x.black.power > 0.05)) c.push("createBlackFlash");
  if (slots.some((x) => x.heal.power > 0.05)) c.push("createHeal");
  if (infBig.power > 0.05) c.push("createInfinity(2 tay)");
  if (surge.level > 0.05) c.push("createSurge");
  if (burst.active) c.push("createBlackBurst");
  if (projectiles.count > 0) c.push("createProjectiles");
  if (crack.count > 0) c.push("createCrack");
  if (purple.busy) c.push("createPurple");
  if (domain.active) c.push("createDomain");
  if (running && !perf.low && (domain.active || purple.busy || slots.some((s) => s.blue.power > 0.05 || s.red.power > 0.05))) c.push("bloomPass");
  if (showSkeleton && running) c.push("drawSkeleton");
  if (soundOn) c.push("sfx");
  if (rec.on) c.push("MediaRecorder");
  return c;
}

function fingerLine(i, info) {
  const parts = FINGER_NAMES.map((n, k) =>
    `${n} <span class="${info.fingerOn[k] ? "ok" : "bad"}">${info.fingerOn[k] ? "✓" : "✗"}</span><sub>${info.fingerPct[k]}</sub>`);
  return `Tay ${i + 1}: ${parts.join(" ")} → <b class="em">${GESTURE_LABELS[info.name]}</b>`;
}

// Cập nhật bảng thông tin phía trên camera (khoảng 5 lần mỗi giây)
function renderHud() {
  if (hudEl.hidden) return;
  const model = hud.kind === "error" ? '<b class="bad">lỗi</b>' : hud.kind === "loading" ? '<b class="warn">đang tải…</b>' : '<b class="ok">sẵn sàng</b>';
  const hands = slots.filter((s) => s.info).length;
  hudModel.innerHTML = `Mô hình: ${model}${running ? ` (${detFps} khung/s)` : ""} · Số tay: <b class="ok">${hands}</b> · Lãnh địa: <b class="${domain.active ? "ok" : "dim"}">${domain.active ? "đang mở" : "chưa mở"}</b>`;
  const slow = running && detFps > 0 && detFps < 15;
  hudWarn.hidden = !slow;
  if (slow) hudWarn.textContent = `⚠ Nhận diện chậm (${detFps} khung/s): hãy đóng ứng dụng / tab khác cho mượt hơn.`;
  const lines = slots.map((s, i) => (s.info ? fingerLine(i, s.info) : "")).filter(Boolean);
  hudHands.innerHTML = lines.length ? lines.join("<br>") : '<span class="dim">Chưa thấy bàn tay</span>';
  hudState.textContent = hud.state;
  hudCode.textContent = "Code: " + Array.from(new Set(activeCode())).join(" · ");
}

/* ---------- Tải mô hình AI ---------- */
async function loadModel() {
  setStatus("loading", "Đang tải mô hình AI...");
  try {
    const fileset = await FilesetResolver.forVisionTasks(WASM_URL);
    const makeOptions = (delegate) => ({
      baseOptions: { modelAssetPath: MODEL_URL, delegate },
      runningMode: "VIDEO",
      numHands: 2 // quét cả hai tay
    });
    try {
      handLandmarker = await HandLandmarker.createFromOptions(fileset, makeOptions("GPU"));
    } catch (gpuErr) {
      console.warn("GPU lỗi, chuyển sang CPU:", gpuErr);
      handLandmarker = await HandLandmarker.createFromOptions(fileset, makeOptions("CPU"));
    }
    if (stream) beginDetection();
    else setStatus("waiting", "Mô hình AI đã sẵn sàng");
  } catch (err) {
    console.error(err);
    modelError = true;
    setStatus("error", "Lỗi camera hoặc mô hình");
    setMessage("Không tải được mô hình AI. Kiểm tra mạng rồi tải lại trang. Camera vẫn có thể bật bình thường.");
  }
}

/* ---------- Camera (trước / sau) ---------- */
async function openStream() {
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 720 }, height: { ideal: wideAngle ? 960 : 1280 } },
    audio: false
  });
  video.srcObject = stream;
  await video.play();
  setAspect();
  stageEl.classList.add("live"); // ẩn màn hình chờ
  // camera trước thì hiển thị lật gương như soi gương, camera sau thì không lật
  mirrored = facing === "user";
  stageEl.classList.toggle("mirror", mirrored);
}
// Khung hiển thị luôn đúng tỉ lệ của camera nên không bị cắt (không bị "zoom")
function setAspect() {
  if (video.videoWidth > 0 && video.videoHeight > 0) {
    aspect = video.videoWidth / video.videoHeight;
    stageEl.style.setProperty("--ar", aspect.toFixed(4));
    fitFrame();
  }
}
// Đặt khung camera vừa trong vùng hiển thị, luôn đúng tỉ lệ camera (không cắt, không zoom)
function fitFrame() {
  const W = stageEl.clientWidth, H = stageEl.clientHeight;
  if (!W || !H) return;
  let w = W, h = W / aspect;
  if (h > H) { h = H; w = H * aspect; }
  frameEl.style.width = Math.round(w) + "px";
  frameEl.style.height = Math.round(h) + "px";
}
video.addEventListener("resize", setAspect);
window.addEventListener("resize", fitFrame);
window.addEventListener("orientationchange", () => setTimeout(fitFrame, 200));
if (window.ResizeObserver) new ResizeObserver(fitFrame).observe(stageEl);
function updateSwitchLabel() {
  switchBtn.textContent = facing === "user" ? "Cam sau" : "Cam trước";
}

async function startCamera() {
  sfx.init(); // phải gọi ngay khi bạn bấm nút thì iPhone mới cho phát âm thanh
  if (!window.isSecureContext) {
    setStatus("error", "Lỗi camera hoặc mô hình");
    setMessage("Trang cần chạy qua HTTPS để dùng camera.");
    return;
  }
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setStatus("error", "Lỗi camera hoặc mô hình");
    setMessage("Trình duyệt này không hỗ trợ camera. Hãy mở bằng Safari.");
    return;
  }
  try {
    setMessage("Đang xin quyền camera...");
    await openStream();
    startBtn.hidden = true;
    stopBtn.hidden = false;
    stateMessage();
    if (handLandmarker) beginDetection();
    else if (!modelError) setStatus("loading", "Đang tải mô hình AI...");
  } catch (err) {
    setStatus("error", "Lỗi camera hoặc mô hình");
    if (err.name === "NotAllowedError") {
      setMessage("Bạn đã từ chối quyền camera. Vào Cài đặt > Apps > Safari > Camera, chọn Hỏi hoặc Cho phép, rồi tải lại trang.");
    } else if (err.name === "NotFoundError") {
      setMessage("Không tìm thấy camera.");
    } else if (err.name === "NotReadableError") {
      setMessage("Camera đang được ứng dụng khác sử dụng.");
    } else {
      setMessage("Lỗi camera: " + err.name);
    }
  }
}

async function switchCamera() {
  const prev = facing;
  facing = facing === "user" ? "environment" : "user";
  if (stream) {
    try {
      await openStream();
      resetEffects();
    } catch (err) {
      console.warn("Không đổi được camera:", err);
      facing = prev;
      setMessage("Không đổi được camera. Máy có thể không có camera này.");
      try { await openStream(); } catch (e) { console.warn(e); }
    }
  }
  updateSwitchLabel();
}

function resetEffects() {
  slots.forEach((s) => {
    s.tracker.reset();
    s.info = null;
    s.landmarks = null;
    s.lastX = null;
    s.blue.reset();
    s.red.reset();
    s.inf.reset();
    s.black.reset();
    s.heal.reset();
  });
  infBig.reset();
  surge.reset();
  blast.reset();
  burst.reset();
  projectiles.reset();
  crack.reset();
  bigGeo = null; surgeTarget = 0; bothFivePrev = false; surgeOn = false;
  purple.reset();
  domain.reset();
  bokeh.reset();
  sfx.stopAll();
  captionEl.classList.remove("show");
  cap.until = 0;
}

function stopCamera() {
  if (rec.on) stopRecording();
  running = false;
  if (rafId) cancelAnimationFrame(rafId);
  rafId = null;
  if (stream) stream.getTracks().forEach((t) => t.stop());
  stream = null;
  video.srcObject = null;
  stageEl.classList.remove("live"); // hiện lại màn hình chờ
  detFps = 0;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  lctx.clearRect(0, 0, lensLayer.width, lensLayer.height);
  resetEffects();
  startBtn.hidden = false;
  stopBtn.hidden = true;
  setMessage("Đã tắt camera.");
  if (modelError) setStatus("error", "Lỗi camera hoặc mô hình");
  else if (handLandmarker) setStatus("waiting", "Mô hình AI đã sẵn sàng");
}

/* ---------- Vòng lặp ---------- */
function beginDetection() {
  if (running) return;
  running = true;
  lastVideoTime = -1;
  lastRender = performance.now();
  setStatus("waiting", "Đang chờ bàn tay");
  stateMessage();
  rafId = requestAnimationFrame(loop);
}

function loop(now) {
  if (!running) return;
  if (video.readyState >= 2 && video.videoWidth > 0) {
    if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      lensLayer.width = canvas.width;
      lensLayer.height = canvas.height;
    }
    if (video.currentTime !== lastVideoTime) {
      lastVideoTime = video.currentTime;
      try {
        handleResult(handLandmarker.detectForVideo(video, performance.now()), now);
        detCount++;
        const tNow = performance.now();
        if (tNow - detStamp >= 1000) { detFps = Math.round((detCount * 1000) / (tNow - detStamp)); detCount = 0; detStamp = tNow; }
      } catch (err) {
        console.error(err);
        running = false;
        setStatus("error", "Lỗi camera hoặc mô hình");
        setMessage("Lỗi khi nhận diện bàn tay. Hãy tải lại trang.");
        return;
      }
    }
    render(now);
  }
  rafId = requestAnimationFrame(loop);
}

// Chia các bàn tay tìm thấy vào 2 ô: ô 0 = bên trái màn hình, ô 1 = bên phải màn hình
function assignHands(list) {
  const out = [null, null];
  const sx = (x) => (mirrored ? canvas.width - x : x); // vị trí trên màn hình
  if (list.length >= 2) {
    list.sort((a, b) => sx(a.info.center.x) - sx(b.info.center.x));
    out[0] = list[0];
    out[1] = list[1];
  } else if (list.length === 1) {
    const h = list[0];
    const cx = h.info.center.x;
    let best = -1, bd = Infinity;
    slots.forEach((s, i) => {
      if (s.lastX !== null) {
        const d = Math.abs(cx - s.lastX);
        if (d < bd) { bd = d; best = i; }
      }
    });
    if (best < 0) best = sx(cx) < canvas.width / 2 ? 0 : 1;
    out[best] = h;
  }
  return out;
}

function handleResult(result, now) {
  const list = [];
  (result.landmarks || []).slice(0, 2).forEach((lm, i) => {
    let label = result.handedness?.[i]?.[0]?.categoryName || "";
    if (SWAP_HANDEDNESS) label = label === "Left" ? "Right" : label === "Right" ? "Left" : label;
    list.push({ landmarks: lm, info: analyzeHand(lm), label });
  });
  const assigned = assignHands(list);

  slots.forEach((slot, i) => {
    const h = assigned[i];
    slot.info = h ? h.info : null;
    slot.landmarks = h ? h.landmarks : null;
    if (h) slot.lastX = h.info.center.x;
    const change = slot.tracker.update(h ? h.info.name : null);
    if (!h && slot.tracker.stable === "none") slot.lastX = null;
    if (change.changed) onGestureChange(i, change.stable, now, change.prev);
  });

  applyEffects(now);
  updateReadout(list);
  stateMessage();
}

// Mỗi lần đổi cử chỉ: hiện tên chiêu + phát âm thanh mở đầu
// Hắc Thiểm rồi nắm tay: cú đấm làm nứt màn hình tại vị trí nắm đấm
function blackPunch(slot, now) {
  const info = slot.info;
  if (!info) return;
  const x = info.center.x, y = info.center.y, u = info.palmSize;
  blast.add(x, y, u * 1.1, 355, now, true);
  crack.add(x, y, u * 7, now, "black", 4.5);
  shakeScreen();
  invertFlash();
  showCaption("黒閃", "Hắc Thiểm — nắm đấm", 2.4, "black");
  sfx.punch();
}

function onGestureChange(i, stable, now, prev) {
  if (stable === "cross") {
    if (!domain.active && now >= domainCooldownUntil) {
      if (domain.start(now, slots[i].info)) sfx.domain();
    }
    return;
  }
  if (domain.active) return; // đang trong lãnh địa thì không hiện chữ chiêu khác
  if (stable === "fist") {
    const slot = slots[i];
    if (prev === "three" || slot.black.power > 0.35) { blackPunch(slot, now); return; }
    if (purple.busy) return; // chiêu Tím tự xử lý khi bạn nắm tay
    // nắm tay: bắn quả cầu Xanh / Đỏ đang có, nảy quanh màn hình rồi nổ
    const minR = Math.min(canvas.width, canvas.height) * 0.07;
    [["blue", slot.blue], ["red", slot.red]].forEach(([kind, orb]) => {
      const d = orb.detonate();
      if (d) projectiles.launch(kind, d.x, d.y, Math.max(d.r, minR), d.dx, d.dy, now);
    });
    return;
  }
  if (stable === "three") { showCaption("黒閃", "Hắc Thiểm — Black Flash", 2.2, "black"); sfx.blackFlash(); }
  else if (stable === "four") { showCaption("反転術式", "Phản Chuyển — Reversal Technique", 2.4, "heal"); sfx.infinity(); }
  else if (stable === "one") { showCaption("蒼", "Xanh — Lapse", 2.2, "blue"); sfx.blue(); }
  else if (stable === "two") { showCaption("赫", "Đỏ — Reversal", 2.2, "red"); sfx.red(); }
  else if (stable === "five") { showCaption("無下限", "Vô Hạn — Infinity", 2.2, "inf"); sfx.infinity(); }
}

function applyEffects(now) {
  const st = slots.map((s) => s.tracker.stable);
  const quiet = domain.active; // trong lãnh địa chỉ còn hiệu ứng lãnh địa

  slots.forEach((slot, i) => {
    const s = st[i];
    slot.blue.setHand(slot.info);
    slot.red.setHand(slot.info);
    slot.inf.setHand(slot.info);
    slot.blue.setActive(!quiet && s === "one" && !purple.firing);
    slot.red.setActive(!quiet && s === "two" && !purple.firing);
    slot.black.setHand(slot.info);
    slot.heal.setHand(slot.info);
    slot.black.setActive(!quiet && s === "three");
    slot.heal.setActive(!quiet && s === "four");
  });

  // 10 ngón: hai tay cùng mở thì thành Vô Hạn toàn phần; chụm lại thì chú lực dâng trào
  const [i0, i1] = [slots[0].info, slots[1].info];
  const both = !!(i0 && i1);
  const bothFive = !quiet && both && st[0] === "five" && st[1] === "five";
  const bothFist = !quiet && both && st[0] === "fist" && st[1] === "fist";
  slots.forEach((slot, i) => slot.inf.setActive(!quiet && st[i] === "five" && !bothFive));
  bigGeo = null; surgeTarget = 0;
  if (bothFive) {
    const u = (i0.palmSize + i1.palmSize) / 2;
    const mid = { x: (i0.center.x + i1.center.x) / 2, y: (i0.center.y + i1.center.y) / 2 };
    const d = Math.hypot(i0.center.x - i1.center.x, i0.center.y - i1.center.y);
    const R = Math.max(u * 1.7, d / 2 + u * 1.25);
    bigGeo = { x: mid.x, y: mid.y, R };
    infBig.setHand({ palmSize: R / 1.25, center: mid });
    surgeTarget = d < u * 1.9 ? 1 : 0;
  }
  infBig.setActive(bothFive);
  if (bothFive && !bothFivePrev) { showCaption("無下限", "Vô Hạn toàn phần", 2.4, "inf"); sfx.infinityBig(); }
  bothFivePrev = bothFive;
  if (surgeTarget > 0 && !surgeOn) { surgeOn = true; showCaption("呪力解放", "Chú lực dâng trào", 2.4, "surge"); sfx.surge(); }
  else if (surgeTarget === 0 && surge.level < 0.2) surgeOn = false;

  // 2 nắm tay chạm nhau: Hắc Thiểm cực đại
  if (bothFist) {
    const u = (i0.palmSize + i1.palmSize) / 2;
    if (Math.hypot(i0.center.x - i1.center.x, i0.center.y - i1.center.y) < u * 1.9) {
      burst.trigger(now, (i0.center.x + i1.center.x) / 2, (i0.center.y + i1.center.y) / 2, u);
    }
  }
  if (domain.active) domain.setHand(slots.find((s) => s.info)?.info);

  // âm thanh kéo dài: còn giữ cử chỉ thì còn tiếng
  const calm = quiet || purple.busy;
  sfx.hold("blue", !calm && st.includes("one"));
  sfx.hold("red", !calm && st.includes("two"));
  sfx.hold("inf", !quiet && st.includes("five"));
  sfx.hold("black", !quiet && st.includes("three"));
  sfx.hold("heal", !quiet && st.includes("four"));

  // Tím: một tay Xanh (1 ngón) + một tay Đỏ (2 ngón): hai quả cầu to lên rồi tự gộp lại
  let pair = null;
  const bi = st.indexOf("one"), ri = st.indexOf("two");
  const twoOrbs = !quiet && bi >= 0 && ri >= 0 && !!slots[bi].info && !!slots[ri].info;
  slots.forEach((slot) => { const k = twoOrbs ? 1.6 : 1; slot.blue.setScale(k); slot.red.setScale(k); });
  if (twoOrbs && slots[bi].blue.power > 0.6 && slots[ri].red.power > 0.6) {
    const ib = slots[bi].info, ir = slots[ri].info;
    pair = { mx: (ib.center.x + ir.center.x) / 2, my: (ib.center.y + ir.center.y) / 2, unit: (ib.palmSize + ir.palmSize) / 2 };
  }
  purple.update(now, pair, st.includes("fist"));
  const k = purple.pullK;
  slots.forEach((slot) => {
    slot.blue.setPull(purple.pull, k);
    slot.red.setPull(purple.pull, k);
  });
}

function updateReadout(list) {
  setStatus(list.length ? "detected" : "waiting");
}

/* ---------- Vẽ ---------- */
// Làm "tỏa sáng" (bloom): thu nhỏ khung hình hiệu ứng rồi phóng to lại, cộng sáng đè lên
const bloomA = document.createElement("canvas");
const bloomB = document.createElement("canvas");
function bloomPass(k = 1) {
  const W = canvas.width, H = canvas.height;
  const w1 = Math.max(8, W >> 3), h1 = Math.max(8, H >> 3);
  const w2 = Math.max(4, W >> 5), h2 = Math.max(4, H >> 5);
  if (bloomA.width !== w1 || bloomA.height !== h1) { bloomA.width = w1; bloomA.height = h1; }
  if (bloomB.width !== w2 || bloomB.height !== h2) { bloomB.width = w2; bloomB.height = h2; }
  const a = bloomA.getContext("2d"), b = bloomB.getContext("2d");
  a.clearRect(0, 0, w1, h1); a.drawImage(canvas, 0, 0, w1, h1);
  b.clearRect(0, 0, w2, h2); b.drawImage(canvas, 0, 0, w2, h2);
  ctx.save();
  ctx.globalCompositeOperation = "lighter";
  ctx.imageSmoothingEnabled = true;
  ctx.globalAlpha = 0.4 * k;
  ctx.drawImage(bloomA, 0, 0, W, H);
  ctx.globalAlpha = 0.32 * k;
  ctx.drawImage(bloomB, 0, 0, W, H);
  ctx.restore();
}

// Khung xương: nét trắng, chấm trắng, nhãn từng ngón (✓ = đang duỗi) và nhãn tay
function drawSkeleton(slot, idx, alpha) {
  const info = slot.info;
  if (!info) return;
  const p = info.points, W = canvas.width;
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineCap = "round";
  ctx.strokeStyle = "rgba(255,255,255,0.88)";
  ctx.lineWidth = Math.max(2, W * 0.0045);
  ctx.beginPath();
  for (const [a, b] of BONES) { ctx.moveTo(p[a].x, p[a].y); ctx.lineTo(p[b].x, p[b].y); }
  ctx.stroke();
  ctx.fillStyle = "#fff";
  const tipIds = [4, 8, 12, 16, 20];
  p.forEach((q, i) => {
    ctx.beginPath();
    ctx.arc(q.x, q.y, tipIds.includes(i) ? W * 0.0095 : W * 0.005, 0, 6.283);
    ctx.fill();
  });
  // chữ phải vẽ "lật lại" vì khung hình đang lật gương
  const X = (x) => (mirrored ? W - x : x);
  const fs = Math.round(W * 0.03);
  drawUnmirrored(() => {
    ctx.font = `700 ${fs}px -apple-system, "Helvetica Neue", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = fs * 0.28;
    ctx.strokeStyle = "rgba(0,0,0,0.75)";
    ctx.fillStyle = "#fff";
    tipIds.forEach((id, k) => {
      const t = `${FINGER_NAMES[k]} ${info.fingerOn[k] ? "✓" : "✗"}`;
      ctx.strokeText(t, X(p[id].x), p[id].y - fs * 1.2);
      ctx.fillText(t, X(p[id].x), p[id].y - fs * 1.2);
    });
    const label = `Tay ${idx + 1}: ${GESTURE_LABELS[info.name]}`;
    ctx.strokeText(label, X(p[0].x), p[0].y + fs * 2);
    ctx.fillText(label, X(p[0].x), p[0].y + fs * 2);
  });
  ctx.restore();
}

function render(now) {
  const rawDt = (now - lastRender) / 1000;
  const dt = Math.min(rawDt, 0.05);
  lastRender = now;
  // tự giảm chất lượng nếu máy chạy chậm (và tăng lại khi nhanh)
  perf.ema = lerp(perf.ema, rawDt, 0.05);
  if (!perf.low && perf.ema > 0.036) { if (++perf.count > 90) { perf.low = true; perf.count = 0; } }
  else if (perf.low && perf.ema < 0.024) { if (++perf.count > 240) { perf.low = false; perf.count = 0; } }
  else perf.count = 0;

  ctx.clearRect(0, 0, canvas.width, canvas.height);
  lctx.clearRect(0, 0, lensLayer.width, lensLayer.height);

  // làm tối nhẹ cảnh thật khi có nguồn sáng mạnh, để ánh sáng nổi bật và thật hơn
  let glowPow = 0;
  slots.forEach((s) => { glowPow = Math.max(glowPow, s.blue.power, s.red.power); });
  const dim = glowPow * 0.2 + (purple.busy ? 0.2 : 0);
  if (dim > 0.01 && !domain.active) {
    ctx.fillStyle = `rgba(0,0,10,${Math.min(dim, 0.4)})`;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }

  // lãnh địa vẽ trước (nằm dưới), rồi mới đến bàn tay và các chiêu
  domain.draw(now, dt);

  const anyEffect = domain.active || slots.some((s) => ["one", "two", "three", "four", "five", "cross"].includes(s.tracker.stable));
  if (showSkeleton) slots.forEach((slot, i) => drawSkeleton(slot, i, anyEffect ? 0.6 : 1));

  slots.forEach((slot) => {
    slot.inf.draw(now, dt);
    slot.heal.draw(now, dt);
    slot.blue.draw(now, dt);
    slot.red.draw(now, dt);
    slot.black.draw(now, dt);
  });
  infBig.draw(now, dt);
  purple.draw(now, dt);
  surge.draw(now, dt, surgeTarget, bigGeo);
  projectiles.draw(now, dt);
  blast.draw(now, dt);
  burst.draw(now, dt);

  // hạt tròn mờ và ánh sáng đầu ngón quanh bàn tay đang dùng chiêu
  if (!perf.low) {
    slots.forEach((slot) => {
      if (!slot.info) return;
      bokeh.emit(slot.info, "blue", slot.blue.power, dt);
      bokeh.emit(slot.info, "red", slot.red.power, dt);
      bokeh.emit(slot.info, "white", Math.max(slot.inf.power * 0.8, infBig.power * 0.8) * (1 + surge.level), dt);
    });
    bokeh.draw(now, dt);
  }

  const anyGlow = domain.active || purple.busy || projectiles.count > 0 || surge.level > 0.05 || blast.count > 0 || slots.some((s) => s.blue.power > 0.05 || s.red.power > 0.05);
  if (anyGlow && !perf.low) bloomPass(domain.active ? 0.3 : 1 + 0.4 * surge.level);

  crack.draw(now); // vết nứt vẽ sau cùng, không bị tỏa sáng

  if (rec.on) drawComposite(performance.now());
}

/* ---------- Quay video ngay trong trang ---------- */
const rec = { on: false, mr: null, chunks: [], canvas: document.createElement("canvas"), ctx: null, startAt: 0, timer: 0, blob: null, name: "", url: "" };

function pickMime() {
  const list = ["video/mp4;codecs=avc1.42E01E,mp4a.40.2", "video/mp4", "video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"];
  if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return "";
  return list.find((m) => MediaRecorder.isTypeSupported(m)) || "";
}

// Ghép camera + hiệu ứng + chữ tên chiêu thành một khung hình để ghi lại
function drawComposite(nowMs) {
  const rc = rec.ctx, W = rec.canvas.width, H = rec.canvas.height;
  rc.save();
  if (nowMs < shakeUntil) {
    const k = (shakeUntil - nowMs) / 500;
    rc.translate(rand(-8, 8) * k, rand(-6, 6) * k);
  }
  if (mirrored) { rc.translate(W, 0); rc.scale(-1, 1); }
  rc.drawImage(video, 0, 0, W, H);
  rc.drawImage(lensLayer, 0, 0, W, H);
  rc.drawImage(canvas, 0, 0, W, H);
  rc.restore();
  if (nowMs < invertUntil) {
    rc.save();
    rc.globalCompositeOperation = "difference";
    rc.fillStyle = "#fff";
    rc.fillRect(0, 0, W, H);
    rc.restore();
  }
  drawCaptionOn(rc, W, H, nowMs);
}

function startRecording() {
  if (!stream || !running) { setMessage("Hãy bật camera trước khi quay."); return; }
  if (!window.MediaRecorder || !rec.canvas.captureStream) {
    setMessage("Trình duyệt này chưa quay được trong trang. Hãy dùng quay màn hình của iPhone.");
    return;
  }
  try {
    rec.canvas.width = canvas.width;
    rec.canvas.height = canvas.height;
    rec.ctx = rec.canvas.getContext("2d");
    const cs = rec.canvas.captureStream(30);
    const as = sfx.getStream();
    if (as) as.getAudioTracks().forEach((t) => cs.addTrack(t));
    const mime = pickMime();
    rec.mr = new MediaRecorder(cs, mime ? { mimeType: mime, videoBitsPerSecond: 6000000 } : undefined);
    rec.chunks = [];
    rec.mr.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.mr.onstop = () => finishRecording(rec.mr.mimeType || mime || "video/mp4");
    rec.mr.start(1000);
    rec.on = true;
    rec.startAt = Date.now();
    recDot.hidden = false;
    updateRecButton();
    rec.timer = setInterval(updateRecButton, 500);
  } catch (err) {
    console.error(err);
    rec.on = false;
    setMessage("Không bắt đầu quay được. Hãy dùng quay màn hình của iPhone.");
  }
}
function updateRecButton() {
  if (!rec.on) { recordBtn.textContent = "● Quay"; recordBtn.classList.remove("live"); return; }
  const s = Math.floor((Date.now() - rec.startAt) / 1000);
  recordBtn.textContent = `■ Dừng ${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
  recordBtn.classList.add("live");
}
function stopRecording() {
  if (!rec.on) return;
  rec.on = false;
  clearInterval(rec.timer);
  recDot.hidden = true;
  updateRecButton();
  try { rec.mr.stop(); } catch (e) { console.warn(e); }
}
function finishRecording(mime) {
  if (!rec.chunks.length) { setMessage("Video quay bị rỗng. Hãy thử lại."); return; }
  rec.blob = new Blob(rec.chunks, { type: mime });
  const ext = mime.includes("mp4") ? "mp4" : "webm";
  rec.name = `gojo-skill-${Date.now()}.${ext}`;
  if (rec.url) URL.revokeObjectURL(rec.url);
  rec.url = URL.createObjectURL(rec.blob);
  resultVideo.src = rec.url;
  resultEl.hidden = false;
  setFullscreen(false);
}
async function saveRecording() {
  if (!rec.blob) return;
  try {
    const file = new File([rec.blob], rec.name, { type: rec.blob.type });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({ files: [file], title: "Gojo Skill" });
      return;
    }
  } catch (err) {
    if (err && err.name === "AbortError") return; // bạn tự đóng bảng chia sẻ
    console.warn(err);
  }
  const a = document.createElement("a");
  a.href = rec.url;
  a.download = rec.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
function closeResult() {
  resultEl.hidden = true;
  resultVideo.pause();
  resultVideo.removeAttribute("src");
  resultVideo.load();
}

/* ---------- Toàn màn hình + thanh nút tự ẩn ---------- */
function isFull() { return document.body.classList.contains("rec"); }
function showToolbar() {
  toolbarEl.classList.remove("hidden");
  clearTimeout(toolbarTimer);
  if (isFull()) toolbarTimer = setTimeout(() => toolbarEl.classList.add("hidden"), 3000);
}
function setFullscreen(on) {
  document.body.classList.toggle("rec", on);
  fsBtn.textContent = on ? "Thu nhỏ" : "Toàn màn hình";
  setTimeout(fitFrame, 60);
  if (on) { setTimeout(() => window.scrollTo(0, 0), 50); showToolbar(); }
  else { clearTimeout(toolbarTimer); toolbarEl.classList.remove("hidden"); }
}

/* ---------- Nút điều khiển ---------- */
startBtn.addEventListener("click", startCamera);
stopBtn.addEventListener("click", stopCamera);
switchBtn.addEventListener("click", switchCamera);
fsBtn.addEventListener("click", () => setFullscreen(!isFull()));
ratioBtn.addEventListener("click", async () => {
  wideAngle = !wideAngle;
  ratioBtn.textContent = wideAngle ? "Khung: 3:4" : "Khung: 9:16";
  if (stream) {
    try { await openStream(); resetEffects(); } catch (err) { console.warn(err); }
  }
});
skelBtn.addEventListener("click", () => {
  showSkeleton = !showSkeleton;
  skelBtn.classList.toggle("on", showSkeleton);
});
codeBtn.addEventListener("click", () => {
  hudEl.hidden = !hudEl.hidden;
  codeBtn.classList.toggle("on", !hudEl.hidden);
  if (!hudEl.hidden) renderHud();
});
// Nút "Lãnh địa": mở Vô Lượng Không Xứ ngay, không cần vắt chéo ngón
domainBtn.addEventListener("click", () => {
  if (!running) { setMessage("Hãy bật camera trước khi mở lãnh địa."); return; }
  if (domain.active || lastRender < domainCooldownUntil) return;
  const info = slots.find((s) => s.info)?.info || null;
  if (domain.start(lastRender, info)) sfx.domain();
});
soundBtn.addEventListener("click", () => {
  soundOn = !soundOn;
  sfx.init();
  sfx.setMuted(!soundOn);
  soundBtn.textContent = soundOn ? "Âm thanh: Bật" : "Âm thanh: Tắt";
});
recordBtn.addEventListener("click", () => (rec.on ? stopRecording() : startRecording()));
saveBtn.addEventListener("click", saveRecording);
closeResultBtn.addEventListener("click", closeResult);
// toàn màn hình: chạm vào màn hình để hiện / ẩn thanh nút
stageEl.addEventListener("pointerup", () => {
  if (!isFull()) return;
  if (toolbarEl.classList.contains("hidden")) showToolbar();
  else toolbarEl.classList.add("hidden");
});
toolbarEl.addEventListener("pointerup", () => { if (isFull()) showToolbar(); });

updateSwitchLabel();
skelBtn.classList.add("on");
codeBtn.classList.add("on");
setMessage("Chờ bắt đầu → bấm \"Bật camera\"");
setInterval(renderHud, 200);
renderHud();
fitFrame();
loadModel();
