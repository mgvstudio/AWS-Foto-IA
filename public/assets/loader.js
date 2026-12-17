/* Pantalla de carga con el logo de AWS y los bloques de marca.
   Se incluye justo después de <body>: <script src="assets/loader.js"></script> */
(function () {
  var d = document, s = d.currentScript;
  var root = (s && s.src ? s.src : 'assets/loader.js').replace(/loader\.js.*$/, '');
  var el = d.createElement('div');
  el.id = 'kload';
  el.innerHTML = '<div class="lg"><img alt="AWS" src="' + root + 'aws-logo-white.svg"><div class="bloques" id="kloadB"></div></div>';
  d.body.insertBefore(el, d.body.firstChild);
  function pinta() { if (window.AWSB) window.AWSB.tira(d.getElementById('kloadB')); }
  if (window.AWSB) pinta(); else { var sc = d.createElement('script'); sc.src = root + 'bloques.js'; sc.onload = pinta; d.head.appendChild(sc); }
  var t0 = Date.now(), done = false;
  function hide() {
    if (done) return; done = true;
    var wait = Math.max(0, 2000 - (Date.now() - t0)); // deja terminar la animación
    setTimeout(function () { el.className = 'out'; setTimeout(function () { el.remove(); }, 700); }, wait);
  }
  if (d.readyState === 'complete') hide(); else window.addEventListener('load', hide);
  setTimeout(hide, 4500); // por si alguna imagen tarda demasiado
})();
