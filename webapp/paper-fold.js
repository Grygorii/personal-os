// The reader owns navigation. This layer only paints the sheet under the finger.
function createPaperFold(viewport, direction, grabY, reverseSide) {
  const box = viewport.getBoundingClientRect();
  const width = viewport.clientWidth, height = viewport.clientHeight;
  const overlay = document.createElement('div');
  overlay.className = 'paper-fold';
  overlay.inert = true;
  overlay.setAttribute('aria-hidden', 'true');
  Object.assign(overlay.style, {
    top: (box.top - viewport.parentElement.getBoundingClientRect().top) + 'px',
    left: viewport.offsetLeft + 'px', width: width + 'px', height: height + 'px'
  });
  const next = document.createElement('div'), back = document.createElement('div');
  next.className = 'fold-next'; back.className = 'fold-back';
  back.append(reverseSide);
  if (viewport.querySelector('canvas')) back.style.backgroundColor = 'white';
  const canvas = document.createElement('canvas');
  const density = Math.min(devicePixelRatio || 1, 2);
  canvas.width = Math.ceil(width * density); canvas.height = Math.ceil(height * density);
  const ctx = canvas.getContext('2d');
  ctx.scale(density, density);
  overlay.append(next, back, canvas);
  viewport.parentElement.append(overlay);

  const full = width * 2.12;
  const corner = grabY < height / 2 ? -1 : 1;
  let distance = 0, contact = grabY, frame = 0, finish = null;
  const rows = Math.max(32, Math.min(96, Math.ceil(height / 10)));
  // A local pull travels along the free edge as tension increases. The tip travels
  // roughly twice as far as the crease, as on a sheet folded back on itself.
  function paint() {
    frame = 0;
    ctx.clearRect(0, 0, width, height);
    const tension = 1.18 * Math.max(0, 1 - distance / full);
    const bend = 16 + distance * .27;
    const spread = distance / (width * .16 + distance);
    // The free corner follows the grip before the far corner. As the user pulls
    // further the crease sweeps diagonally into the sheet rather than denting it.
    const nearTension = .38 * (1 - spread) - .56 * spread;
    const edge = direction > 0 ? width : 0;
    const points = [];
    for (let i = 0; i <= rows; i++) {
      const y = height * i / rows;
      const alongEdge = y - contact;
      const lag = (Math.hypot(alongEdge, bend) - bend) * tension * (alongEdge * corner > 0 ? nearTension : 1);
      const pull = Math.max(0, distance - lag);
      const roll = Math.min(pull * .14, width * .037);
      const tip = edge - direction * pull;
      const crease = edge - direction * (pull * .5 + roll);
      points.push({ y, tip, crease, depth: Math.min(1, pull / 52) });
    }
    const coords = (p, key) => p[key].toFixed(2) + 'px ' + p.y.toFixed(2) + 'px';
    const crease = points.map(p => coords(p, 'crease'));
    const tip = points.map(p => coords(p, 'tip')).reverse();
    next.style.clipPath = 'polygon(' + crease.join(',') + ',' + edge + 'px 100%,' + edge + 'px 0px)';
    back.style.clipPath = 'polygon(' + crease.concat(tip).join(',') + ')';
    const spine = edge - direction * distance * .5;
    reverseSide.style.transform = 'translateX(' + (2 * spine - width) + 'px) scaleX(-1)';

    function ribbon(from, to, color) {
      ctx.beginPath();
      for (let i = 0; i <= rows; i++) {
        const p = points[i];
        if (i) ctx.lineTo(from(p), p.y); else ctx.moveTo(from(p), p.y);
      }
      for (let i = rows; i >= 0; i--) ctx.lineTo(to(points[i]), points[i].y);
      ctx.closePath(); ctx.fillStyle = color; ctx.fill();
    }
    // Narrow, overlapping ribbons follow the curved crease. Each successive shadow
    // band falls off across the page underneath, independent of the reading theme.
    for (let n = 8; n > 0; n--) {
      ribbon(p => p.crease, p => p.crease + direction * p.depth * n * 2.4, 'rgba(0,0,0,.033)');
      ribbon(p => p.tip, p => p.tip - direction * p.depth * n * 1.3, 'rgba(0,0,0,.019)');
    }
    const axis = p => p.crease - p.tip;
    for (let i = 0; i < 24; i++) {
      const t = (i + .5) / 24;
      const dark = .22 * t ** 3 + .095 * Math.exp(-t * 13);
      const light = .23 * Math.exp(-((t - .38) ** 2) / .046);
      const color = light > dark ? 'rgba(255,255,255,' + (light - dark) + ')' : 'rgba(0,0,0,' + (dark - light) + ')';
      ribbon(p => p.tip + axis(p) * i / 24, p => p.tip + axis(p) * (i + 1) / 24, color);
    }
  }

  function move(pull, y) {
    distance = Math.min(full, Math.max(0, pull));
    contact = Math.min(height, Math.max(0, y));
    if (!frame) frame = requestAnimationFrame(paint);
  }
  function settle(complete) {
    cancelAnimationFrame(frame);
    const from = distance, to = complete ? full : 0, start = performance.now();
    const duration = Math.max(100, Math.min(340, 110 + 230 * Math.abs(to - from) / full));
    return new Promise(resolve => {
      finish = resolve;
      function step(now) {
        const fraction = Math.min(1, (now - start) / duration);
        distance = from + (to - from) * (1 - (1 - fraction) ** 2);
        paint();
        if (fraction < 1) frame = requestAnimationFrame(step);
        else { finish = null; resolve(); }
      }
      frame = requestAnimationFrame(step);
    });
  }
  function remove() {
    cancelAnimationFrame(frame);
    overlay.remove();
    if (finish) { finish(); finish = null; }
  }
  paint();
  return { next, move, settle, remove };
}
