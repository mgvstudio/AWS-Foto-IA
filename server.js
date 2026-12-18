import express from 'express';
import dotenv from 'dotenv';
import sharp from 'sharp';
import archiver from 'archiver';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

dotenv.config();

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 3000;
const GOOGLE_API_KEY = process.env.GOOGLE_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash-image';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const MAX_FOTOS = parseInt(process.env.MAX_FOTOS_GUARDADAS || '500', 10);
const REFS = path.join(__dirname, 'referencias'); // imágenes de estilo que se mandan a la IA (no se sirven)

const PUBLIC = path.join(__dirname, 'public');
const ASSETS = path.join(PUBLIC, 'assets');
const DOWNLOADS = path.join(__dirname, 'downloads');
fs.mkdirSync(DOWNLOADS, { recursive: true });

const app = express();
app.set('trust proxy', true);
app.use(express.json({ limit: '16mb' }));
app.use(express.urlencoded({ extended: false }));
app.use(express.static(PUBLIC));
app.use('/downloads', express.static(DOWNLOADS, { maxAge: '1d' }));

/* ---------------- utilidades ---------------- */
const FILE_RE = /^aws_\d{8}_\d{6}_[a-f0-9]{8}\.jpg$/;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// URL base pública (en localhost usa la IP de la red para que el QR funcione desde el celular)
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL.replace(/\/$/, '');
  const host = req.get('host');
  if (/^(localhost|127\.0\.0\.1)/.test(host)) {
    const port = host.split(':')[1] || PORT;
    for (const list of Object.values(os.networkInterfaces())) {
      for (const i of list || []) if (i.family === 'IPv4' && !i.internal) return `http://${i.address}:${port}`;
    }
  }
  return `${req.protocol}://${host}`;
}

function sello() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function listarCartas() {
  return fs.readdirSync(DOWNLOADS).filter(f => FILE_RE.test(f))
    .map(f => ({ f, t: fs.statSync(path.join(DOWNLOADS, f)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
}

function limpiarAntiguas() {
  try { for (const { f } of listarCartas().slice(MAX_FOTOS)) for (const x of [f, 't_' + f]) fs.rmSync(path.join(DOWNLOADS, x), { force: true }); }
  catch (e) { console.error('[foto-ia] limpieza:', e.message); }
}

/* ---------------- composición del retrato ---------------- */
const W = 1200, H = 1800; // 2:3 (se imprime en 4x6 in)

async function componerRetrato(genBuf) {
  // La IA devuelve ~2:3; se recorta a cubrir para asegurar el tamaño exacto
  const base = await sharp(genBuf).resize(W, H, { fit: 'cover', position: 'centre' })
    .modulate({ brightness: 1.1 }).toBuffer(); // un poco más de luz para que las sombras no tapen el rostro

  // Degradado inferior para que el logo siempre se lea y logo AWS (blanco) abajo a la izquierda
  const degradado = Buffer.from(`<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><defs>
    <linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".88"/></linearGradient></defs>
    <rect x="0" y="${H - 360}" width="${W}" height="360" fill="url(#g)"/></svg>`);
  const logoW = 300;
  const logo = await sharp(path.join(ASSETS, 'aws-logo-white.svg'), { density: 300 }).resize({ width: logoW }).png().toBuffer();
  const logoH = (await sharp(logo).metadata()).height;

  // Tira con los 12 bloques de la guía de marca (sin modificar), abajo a la derecha
  const tile = 84, gap = 10;
  const colores = JSON.parse(fs.readFileSync(path.join(ASSETS, 'bloques', 'colores.json'), 'utf8'));
  const piezas = [];
  for (let i = 0; i < 6; i++) {
    const g = await sharp(path.join(ASSETS, 'bloques', `glifo-${String(i + 1).padStart(2, '0')}.png`)).resize(tile, tile).png().toBuffer();
    const fondo = await sharp({ create: { width: tile, height: tile, channels: 3, background: colores[i] } }).png().toBuffer();
    piezas.push({ input: await sharp(fondo).composite([{ input: g }]).png().toBuffer(), left: W - 70 - (6 * tile + 5 * gap) + i * (tile + gap), top: H - 70 - tile });
  }
  return sharp(base).composite([
    { input: degradado, left: 0, top: 0 },
    { input: logo, left: 70, top: H - 70 - logoH },
    ...piezas,
  ]).jpeg({ quality: 92 }).toBuffer();
}

/* ---------------- API ---------------- */
const leeRef = f => { const r = path.join(REFS, f); return fs.existsSync(r) ? fs.readFileSync(r) : null; };

app.post('/api/generate', async (req, res) => {
  const t0 = Date.now();
  const fail = (msg, code = 400) => res.status(code).json({ ok: false, error: msg });
  try {
    if (!GOOGLE_API_KEY) return fail('Falta configurar GOOGLE_API_KEY', 500);

    const m = /^data:image\/(jpeg|png|webp);base64,/.exec(String(req.body?.image || ''));
    if (!m) return fail('Toma o sube una foto');
    const foto = Buffer.from(req.body.image.slice(req.body.image.indexOf(',') + 1), 'base64');
    if (!foto.length || foto.length > 10 * 1024 * 1024) return fail('La foto no es válida o pesa más de 10 MB');

    // Solo van la foto de la persona y la hoja de bloques. Una imagen de estilo hacía que la IA copiara
    // otra cara o los bordes de la silueta (manchas y cortes en el retrato); el estilo se describe en el texto.
    const bloques = leeRef('bloques.png');
    const img = (buf, mime) => ({ inline_data: { mime_type: mime, data: buf.toString('base64') } });

    // Cada imagen va etiquetada justo antes para que la IA no confunda cuál es la persona
    const partes = [
      { text: 'Create a new SIDE PROFILE portrait (head seen from the side, facing left) of ONE specific real person. SUBJECT PHOTO (the only source of the person\'s identity):' },
      img(foto, `image/${m[1]}`),
    ];
    if (bloques) partes.push(
      { text: 'BLOCK SHEET (the square tiles used to build the mosaic):' },
      img(bloques, 'image/png'),
    );

    const prompt = 'INSTRUCTIONS.\n'
      + 'IDENTITY (most important rule, above any style): the person in the result MUST be the person in the SUBJECT PHOTO, as if the same camera session had photographed them from another angle. Anyone who knows them must recognize them immediately. Never replace them with a different, generic or model-like face. '
      + 'Keep their real face: same face shape and width, forehead, jawline and chin, eyes and eyelids, eyebrows, nose shape and size, lips, ears, skin tone, apparent age, gender presentation, body build, hairline, hairstyle, hair length, hair color and volume. Keep moles, freckles and wrinkles. Do not idealize, beautify, slim, rejuvenate or change ethnicity. '
      + 'Accessories: glasses, earrings, piercings and headwear appear ONLY if they are in the SUBJECT PHOTO, with the same shape. Facial hair exactly as in the SUBJECT PHOTO: if they have none, keep them clean-shaven. '
      + 'Keep the clothing of the SUBJECT PHOTO. If the photo shows several people, use only the one closest and largest in the frame.\n'
      + 'POSE (mandatory): SIDE PROFILE. The person is turned sideways to the camera, head and body rotated a full 90 degrees like a classic profile photograph, only ONE eye visible, facing the LEFT edge of the frame and looking slightly up. The outline of the forehead, nose, lips and chin is clearly silhouetted against the background, one ear is visible, and the far eye and far cheek are completely hidden. A frontal or slightly turned head is WRONG, even though the SUBJECT PHOTO is frontal: re-photograph the same person from their side. Shoulders also angled to the side.\n'
      + 'LIGHTING, SHADOW STYLE: dramatic cinematic chiaroscuro. A soft key light comes from the left, the side the face looks toward, and clearly lights the profile: forehead, eye, nose, lips and chin, with natural skin color and detail. From the cheek toward the ear, neck and back of the head the light falls off into deep, soft, elegant shadow that blends into the very dark background. A thin magenta and violet rim light separates the back of the head and shoulders from the background. High contrast and moody, but the face features are always readable, never a black silhouette.\n'
      + 'RETOUCH: high-end magazine retouching of the photograph: correct white balance, warm natural skin tone, clean even complexion, reduced shine, under-eye shadows and camera noise, very sharp eyes, crisp detail in hair and beard. Keep natural skin texture and never change the shape or proportion of any feature. Photographic quality, NOT a cartoon, NOT an illustration.\n'
      + 'MOSAIC (essential, the signature of this portrait, clearly prominent): a dense, tall staircase of glowing square tiles in a regular grid on the LEFT side of the image, in front of the face (the side the nose points to), never behind the back of the head. About 60 to 90 tiles, edge to edge, running from the level of the top of the head down to below the chin. Its right edge is stepped and follows the contour of THIS person\'s forehead, nose, lips and chin without ever covering the skin, beard or hair; its left edge is ragged, with a few short rows sticking out, and fades into the dark background. All tiles have the same size, each about 6% of the image width, never tiny. If they wear glasses, the blocks reflect softly on the lenses.\n'
      + (bloques ? 'TILES: use EXACTLY the 12 tiles of the BLOCK SHEET, same glyphs and same flat colors (orange, yellow, pink, purple, green, brown, mauve, plum, dark orange, dark yellow, dark purple, olive), and also blue; the glyph is ALWAYS pure black; include several orange (#FF6200) tiles; never invent new glyphs. Perfectly square, sharp, in a regular grid, with a small neon glow.\n' : '')
      + 'FRAMING: vertical 2:3, medium shot with space to breathe. The WHOLE head is inside the frame: all the hair, forehead, nose, chin, beard and back of the head, with a clear margin of at least 8% of the width on the right and above. Nothing is cropped or touches the edges; the head is about half of the frame width, centered slightly to the right, shoulders below, the block mosaic on the left. Leave the bottom 15% of the frame dark and empty.\n'
      + 'CLEAN IMAGE: no smudges, stains, blotches, haze, light leaks, coloured patches, aura or outline drawn around the person. The background on the right side is plain, uniform, very dark.\n'
      + 'Respectful and family friendly. ABSOLUTELY NO text, letters, numbers, words, captions, watermarks or logos anywhere in the image.\n'
      + 'Before finishing, check all three: (1) it is a true side profile with only one eye visible; (2) it has the shadow style, with the profile well lit and the rest falling into shadow; (3) it is clearly the same person as in the SUBJECT PHOTO.';
    partes.push({ text: prompt });

    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GOOGLE_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: partes }],
        generationConfig: { temperature: 0.4, responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '2:3' } },
      }),
      signal: AbortSignal.timeout(150000),
    });
    const json = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error('[foto-ia] Gemini', r.status, JSON.stringify(json).slice(0, 800));
      return fail(`El servicio de IA respondió con error (${r.status}). ${json?.error?.message || ''}`, 502);
    }
    const parts = json?.candidates?.[0]?.content?.parts || [];
    const genB64 = parts.map(p => p.inlineData?.data || p.inline_data?.data).find(Boolean);
    if (!genB64) {
      const reason = json?.candidates?.[0]?.finishReason || json?.promptFeedback?.blockReason || 'sin imagen';
      return fail(`La IA no devolvió imagen (${reason}). Intenta con otra foto.`, 502);
    }

    const retrato = await componerRetrato(Buffer.from(genB64, 'base64'));
    const file = `aws_${sello()}_${crypto.randomBytes(4).toString('hex')}.jpg`;
    fs.writeFileSync(path.join(DOWNLOADS, file), retrato);
    await sharp(retrato).resize({ width: 360 }).jpeg({ quality: 80 }).toFile(path.join(DOWNLOADS, 't_' + file)); // miniatura para el tablero
    limpiarAntiguas();

    const base = baseUrl(req);
    res.json({ ok: true, image: `downloads/${file}`, page: `${base}/d?f=${file}`, file, segundos: +((Date.now() - t0) / 1000).toFixed(2) });
  } catch (e) {
    console.error('[foto-ia]', e);
    fail(e.name === 'TimeoutError' ? 'La IA tardó demasiado. Intenta de nuevo.' : 'Error al generar el retrato', 500);
  }
});

/* ---------------- página de descarga (QR) ---------------- */
const head = (title) => `<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><link rel="icon" href="assets/favicon.svg"><link rel="stylesheet" href="assets/brand.css">`;

app.get(['/d', '/d.php'], (req, res) => {
  const f = path.basename(String(req.query.f || ''));
  const ok = FILE_RE.test(f) && fs.existsSync(path.join(DOWNLOADS, f));
  if ('dl' in req.query && ok) return res.download(path.join(DOWNLOADS, f), 'Retrato-AWS.jpg');
  res.status(ok ? 200 : 404).send(`${head('Tu retrato · AWS Foto con IA')}
<style>main{max-width:460px;margin:0 auto;padding:0 16px 40px}.ph{border-radius:6px;box-shadow:0 18px 60px rgba(176,82,255,.3);width:100%}</style></head>
<body class="pattern"><script src="assets/loader.js"></script>
<header class="topbar"><img class="logo" src="assets/aws-logo-white.svg" alt="AWS"><span class="eyebrow">Foto con IA</span></header>
<main class="stack">${ok ? `
  <img class="ph" src="downloads/${esc(f)}" alt="Tu retrato AWS">
  <a class="btn block" href="d?f=${encodeURIComponent(f)}&dl=1">Descargar imagen</a>
  <button class="btn ghost block" id="share" hidden>Compartir</button>
  <p class="muted" style="text-align:center;font-size:.85rem">En iPhone también puedes mantener presionada la imagen y elegir “Guardar en Fotos”.</p>` : `
  <div class="card" style="text-align:center"><h2>Imagen no encontrada</h2><p class="muted">Es posible que ya haya expirado.</p></div>`}
</main>
<script>
const b=document.getElementById('share');
if(b&&navigator.canShare){b.hidden=false;b.onclick=async()=>{try{const r=await fetch(document.querySelector('.ph').src);const file=new File([await r.blob()],'Retrato-AWS.jpg',{type:'image/jpeg'});
if(navigator.canShare({files:[file]}))await navigator.share({files:[file],title:'Mi retrato AWS'});}catch(e){}}}
</script></body></html>`);
});

/* ---------------- galería (admin) ---------------- */
const token = () => crypto.createHmac('sha256', ADMIN_PASSWORD).update('aws_foto_admin').digest('hex');
const isAdmin = req => ADMIN_PASSWORD && (req.get('cookie') || '').split(/;\s*/).includes(`aws_foto=${token()}`);

app.post(['/galeria', '/galeria.php'], (req, res) => {
  const pass = String(req.body?.password || '');
  const okPass = ADMIN_PASSWORD && pass.length === ADMIN_PASSWORD.length && crypto.timingSafeEqual(Buffer.from(pass), Buffer.from(ADMIN_PASSWORD));
  if (okPass) res.setHeader('Set-Cookie', `aws_foto=${token()}; Path=/; HttpOnly; SameSite=Lax; Max-Age=43200`);
  res.redirect(303, okPass ? 'galeria' : 'galeria?e=1');
});

app.get(['/galeria', '/galeria.php'], (req, res) => {
  if ('salir' in req.query) { res.setHeader('Set-Cookie', 'aws_foto=; Path=/; Max-Age=0'); return res.redirect(303, 'galeria'); }
  if (!isAdmin(req)) {
    return res.send(`${head('AWS Foto IA · Acceso')}</head><body style="background:#000;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:16px">
<form method="post" class="card stack" style="max-width:360px;width:100%;text-align:center">
  <p class="eyebrow">AWS Foto IA</p><h2>Panel de administrador</h2>
  ${ADMIN_PASSWORD ? '' : '<p class="muted">Configura ADMIN_PASSWORD para entrar.</p>'}
  ${'e' in req.query ? '<p style="color:var(--naranja)">Contraseña incorrecta</p>' : ''}
  <input type="password" name="password" placeholder="Contraseña" autofocus required>
  <button class="btn block">Entrar</button>
</form></body></html>`);
  }
  const files = listarCartas();
  const fmt = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`; };
  res.send(`${head('Galería · AWS Foto con IA')}
<style>main{max-width:1200px;margin:0 auto;padding:0 16px 60px}.g{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:14px}.c{position:relative;border-radius:8px;outline:3px solid transparent;cursor:pointer}.c.sel{outline-color:var(--naranja)}.c img{border-radius:8px;width:100%;display:block}.c span{font-size:.8rem;color:var(--muted)}.c .k{position:absolute;top:8px;left:8px;width:22px;height:22px;accent-color:#FF6200}.acc{display:flex;flex-wrap:wrap;gap:6px;margin:6px 0}.acc .btn{flex:1;padding-left:8px;padding-right:8px}dialog{margin:auto;border:0;border-radius:16px;padding:24px;max-width:340px;width:calc(100% - 32px);text-align:center;background:#131313;color:#F5F3EF;box-shadow:0 20px 60px rgba(0,0,0,.6)}dialog::backdrop{background:rgba(0,0,0,.5)}dialog .row{justify-content:center;margin-top:18px}.bar{position:sticky;top:0;z-index:5;background:#000;padding:10px 0;display:flex;gap:10px;align-items:center;flex-wrap:wrap;border-bottom:1px solid var(--line)}</style></head>
<body style="background:#000">
<header class="topbar"><img class="logo" src="assets/aws-logo-white.svg" alt="AWS"><div class="row"><a class="btn ghost sm" href="./">Kiosco</a><a class="btn ghost sm" href="galeria?salir=1">Salir</a></div></header>
<main class="stack">
  <div><p class="eyebrow">Administrador</p><h1>Galería · <span id="tot">${files.length}</span> retratos</h1></div>
  <div class="bar"><button class="btn ghost sm" id="todas">Seleccionar todas</button><button class="btn ghost sm" id="ninguna">Quitar selección</button><button class="btn sm" id="bajar" disabled>Descargar seleccionadas (0)</button><a class="btn sm" id="zipTodas" href="galeria/zip">Descargar todas (ZIP)</a><button class="btn ghost sm" id="borrar" disabled>Borrar seleccionadas (0)</button><a class="btn ghost sm" href="tablero" target="_blank">Ver tablero</a></div>
  <div class="g" id="g">${files.slice(0, 300).map(({ f, t }) => `<div class="c" data-f="${esc(f)}"><input class="k" type="checkbox"><img loading="lazy" src="downloads/${esc(f)}" alt=""><span>${fmt(t)}</span><div class="acc"><button class="btn sm bajar1">Descargar</button><button class="btn ghost sm x">Eliminar</button></div></div>`).join('')}</div>
</main>
<dialog id="dlg"><form method="dialog"><h2>¿Estás seguro?</h2><p id="msg"></p><div class="row"><button class="btn ghost sm" value="no" autofocus>Cancelar</button><button class="btn sm" value="si">Sí, continuar</button></div></form></dialog>
<form id="zip" method="post" action="galeria/zip" hidden><input name="files"></form>
<script>
const g=document.getElementById('g'),bt=document.getElementById('borrar');
const cards=()=>[...g.querySelectorAll('.c')],sel=()=>cards().filter(c=>c.querySelector('.k').checked);
function upd(){cards().forEach(c=>c.classList.toggle('sel',c.querySelector('.k').checked));const n=sel().length;bt.textContent='Borrar seleccionadas ('+n+')';bt.disabled=!n;
  const bj=document.getElementById('bajar');bj.textContent='Descargar seleccionadas ('+n+')';bj.disabled=!n}
function seguro(texto){const d=document.getElementById('dlg');document.getElementById('msg').textContent=texto;d.returnValue='';d.showModal();
  return new Promise(ok=>d.addEventListener('close',()=>ok(d.returnValue==='si'),{once:true}))}
async function borra(list){if(!list.length||!await seguro('Se eliminará(n) '+list.length+' retrato(s). No se puede deshacer.'))return;
  const r=await fetch('galeria/borrar',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({files:list.map(c=>c.dataset.f)})});
  if(!r.ok)return alert('No se pudo borrar');list.forEach(c=>c.remove());document.getElementById('tot').textContent=(await r.json()).total;upd()}
g.addEventListener('click',e=>{const c=e.target.closest('.c');if(!c)return;
  if(e.target.classList.contains('x')){borra([c]);return}
  if(e.target.classList.contains('bajar1')){seguro('Se descargará este retrato.').then(si=>{if(!si)return;const a=document.createElement('a');a.href='downloads/'+c.dataset.f;a.download=c.dataset.f;a.click()});return}
  if(e.target.classList.contains('k')){upd();return}
  const k=c.querySelector('.k');k.checked=!k.checked;upd()});
bt.onclick=()=>borra(sel());
document.getElementById('bajar').onclick=async()=>{const l=sel();if(!await seguro('Se descargarán '+l.length+' retrato(s) en un ZIP.'))return;const f=document.getElementById('zip');f.files.value=l.map(c=>c.dataset.f).join(',');f.submit()};
document.getElementById('zipTodas').onclick=async e=>{e.preventDefault();if(await seguro('Se descargarán todos los retratos en un ZIP.'))location.href='galeria/zip'};
document.getElementById('todas').onclick=()=>{cards().forEach(c=>c.querySelector('.k').checked=true);upd()};
document.getElementById('ninguna').onclick=()=>{cards().forEach(c=>c.querySelector('.k').checked=false);upd()};
</script></body></html>`);
});

app.post('/galeria/borrar', (req, res) => {
  if (!isAdmin(req)) return res.status(401).json({ error: 'No autorizado' });
  const lista = Array.isArray(req.body?.files) ? req.body.files.slice(0, 500) : [];
  for (const x of lista) {
    const f = path.basename(String(x));
    if (FILE_RE.test(f)) for (const n of [f, 't_' + f]) fs.rmSync(path.join(DOWNLOADS, n), { force: true });
  }
  res.json({ total: listarCartas().length });
});

/* ---------------- descarga en ZIP (admin) ---------------- */
function enviarZip(res, files) {
  if (!files.length) return res.status(404).send('No hay fotos para descargar');
  res.attachment(`retratos-aws-${sello()}.zip`);
  const zip = archiver('zip', { store: true }); // los JPG ya vienen comprimidos
  zip.on('error', e => { console.error('[foto-ia] zip:', e.message); res.destroy(e); });
  zip.pipe(res);
  for (const f of files) zip.file(path.join(DOWNLOADS, f), { name: f });
  zip.finalize();
}

app.get('/galeria/zip', (req, res) => {
  if (!isAdmin(req)) return res.redirect(303, '../galeria');
  enviarZip(res, listarCartas().map(x => x.f));
});

app.post('/galeria/zip', (req, res) => {
  if (!isAdmin(req)) return res.redirect(303, '../galeria');
  const pedidas = new Set(String(req.body?.files || '').split(','));
  enviarZip(res, listarCartas().map(x => x.f).filter(f => pedidas.has(f)));
});

/* ---------------- impresión ---------------- */
app.get('/imprimir', (req, res) => {
  const f = path.basename(String(req.query.f || ''));
  if (!FILE_RE.test(f) || !fs.existsSync(path.join(DOWNLOADS, f))) return res.status(404).send('No encontrada');
  res.send(`<!DOCTYPE html><html lang="es"><head><meta charset="UTF-8"><title>Imprimir retrato</title>
<style>@page{size:4in 6in;margin:0}html,body{margin:0;height:100%;background:#fff}
body{display:flex;align-items:center;justify-content:center}img{max-width:100%;max-height:100vh;object-fit:contain}</style></head>
<body><img src="downloads/${esc(f)}" onload="setTimeout(()=>{window.focus();window.print()},150)"></body></html>`);
});

/* ---------------- tablero gigante ---------------- */
app.get('/api/ultimas', (req, res) => {
  const lista = listarCartas().slice(0, 60).map(({ f, t }) => ({
    f, t, img: fs.existsSync(path.join(DOWNLOADS, 't_' + f)) ? `downloads/t_${f}` : `downloads/${f}`, full: `downloads/${f}`,
  }));
  res.set('Cache-Control', 'no-store').json({ total: listarCartas().length, cartas: lista });
});
app.get('/tablero', (req, res) => res.sendFile(path.join(PUBLIC, 'tablero.html')));

app.get('/healthz', (req, res) => res.send('ok'));

app.listen(PORT, () => {
  console.log(`AWS · Construye tu retrato (Foto con IA) en http://localhost:${PORT}`);
  if (!GOOGLE_API_KEY) console.warn('⚠ Falta GOOGLE_API_KEY en .env');
  if (!ADMIN_PASSWORD) console.warn('⚠ Falta ADMIN_PASSWORD en .env (la galería queda bloqueada)');
});
