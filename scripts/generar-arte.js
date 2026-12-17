// Genera las ilustraciones de muestra de cada carta (public/assets/cartas/N.jpg) con Gemini.
// Uso: node scripts/generar-arte.js            (solo las que faltan)
//      node scripts/generar-arte.js 3 7        (regenera esas cartas)
import dotenv from 'dotenv';
import sharp from 'sharp';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { CARTAS } from '../cartas.js';

dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(__dirname, '..', 'public', 'assets', 'cartas');
fs.mkdirSync(OUT, { recursive: true });
const KEY = process.env.GOOGLE_API_KEY;
if (!KEY) { console.error('Falta GOOGLE_API_KEY en .env'); process.exit(1); }

const pedir = process.argv.slice(2).map(Number).filter(Boolean);
const lista = Object.entries(CARTAS).filter(([n]) => pedir.length ? pedir.includes(+n) : !fs.existsSync(path.join(OUT, `${n}.jpg`)));

for (const [n, c] of lista) {
  const prompt = `Illustration for a traditional Mexican loteria card: ${c.arte}. `
    + 'Mood: dramatic Mexican heartbreak ("despecho"), telenovela and ranchera passion, bittersweet but full of life. '
    + 'VIVID, intensely saturated, luminous colors (hot red, magenta, electric turquoise, golden yellow, deep violet) with strong contrast, '
    + 'dramatic cinematic rim light and a glowing colorful background, lively dynamic composition. '
    + 'Finely hand-painted vintage oil illustration with natural volume and lifelike textures, subtle aged print grain, single centered subject. NOT a cartoon, no black outlines, nothing dull or washed out. '
    + 'Vertical 3:4. ABSOLUTELY NO text, letters, numbers, frame, border or logo.';
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': KEY },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseModalities: ['IMAGE'], imageConfig: { aspectRatio: '3:4' } } }),
  });
  const j = await r.json();
  const b64 = (j?.candidates?.[0]?.content?.parts || []).map(p => p.inlineData?.data).find(Boolean);
  if (!b64) { console.error(`✗ ${n} ${c.titulo}:`, r.status, JSON.stringify(j).slice(0, 200)); continue; }
  await sharp(Buffer.from(b64, 'base64')).resize(480, 640, { fit: 'cover' }).jpeg({ quality: 84 }).toFile(path.join(OUT, `${n}.jpg`));
  console.log(`✓ ${n} ${c.titulo}`);
}
