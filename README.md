# Kyndryl · La Lotería con IA

Kiosco donde la persona elige una carta de lotería, se toma una foto y Gemini la convierte en carta con el logo de Kyndryl. Al final escanea un QR para descargarla.

Hecho en **Node.js + Express**. La carta se arma con `sharp` usando la tipografía Everett.

## Correr en tu computadora
```
npm install
npm start
```
Abre http://localhost:3100 (o el puerto de tu `.env`).

La tipografía Everett no está en el repositorio (licencia comercial). Copia `Everett-Light.otf`, `Everett-Regular.otf` y `Everett-Medium.otf` en `public/assets/fonts/`; sin ella la carta usa una fuente libre.

Copia `.env.example` como `.env` y llena:
- `GOOGLE_API_KEY` — API key de Google AI Studio (modelo `gemini-2.5-flash-image`)
- `ADMIN_PASSWORD` — contraseña de la galería

## Publicar en Render
New → Web Service → este repositorio, runtime **Node**:
- Build Command: `npm install`
- Start Command: `npm start`
- Environment: `GOOGLE_API_KEY` y `ADMIN_PASSWORD`

En el plan gratuito el disco se borra al reiniciar: las cartas (y sus QR) duran mientras el servicio no se reinicie.

## Páginas
- `/` — kiosco (tablet): elige canción de despecho o personaje, foto, carta, **Imprimir** y QR
- `/tablero` — tablero gigante para la pantalla: se llena en vivo con cada carta nueva (tecla F = pantalla completa)
- `/d?f=archivo` — descarga (a donde lleva el QR)
- `/galeria` — galería de cartas (pide contraseña)

## Cartas
Se editan en `cartas.js`. Las ilustraciones de muestra del kiosco están en `public/assets/cartas/` y se generan con:
```
node scripts/generar-arte.js          # solo las que faltan
node scripts/generar-arte.js 3 7      # regenera las cartas 3 y 7
```

## Impresión
El botón **Imprimir** abre la carta en formato 4×6". En la tablet o PC del kiosco, deja como predeterminada la impresora de fotos y sin márgenes.
