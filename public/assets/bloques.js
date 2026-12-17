/* Bloques AWS (Graphic System · Block Colors).
   Los 12 bloques son los de la guía de marca: el glifo siempre es negro y el fondo puede
   ser cualquier color de la paleta. Los glifos viven en assets/bloques/glifo-NN.png. */
(function () {
  var base = (document.currentScript && document.currentScript.src || 'assets/bloques.js').replace(/bloques\.js.*$/, 'bloques/');
  // Color de cada bloque tal como aparece en la guía (orden de la página "Block Colors")
  var COLORES = ['#FF6200', '#F3C300', '#FF4D8B', '#B052FF', '#6EE750', '#AC6F5C', '#B85E97', '#97529B', '#A6360D', '#563B04', '#580E98', '#3B4400'];
  var EXTRA = ['#0578FF', '#5F95F0', '#D27DE3', '#FF7A28', '#FFDD42', '#86C348', '#FE7AAA', '#6EE750']; // otros colores de la paleta de acentos
  function glifo(i) { return base + 'glifo-' + String(i + 1).padStart(2, '0') + '.png'; }
  // Fondo CSS de un bloque: glifo negro sobre su color
  function css(i, color) { return 'url(' + glifo(i) + ') center/100% 100% no-repeat,' + (color || COLORES[i]); }
  // Tira con los 12 bloques originales
  function tira(el, size) {
    if (size) el.style.setProperty('--b', size);
    el.classList.add('bloques');
    el.innerHTML = COLORES.map(function (c, i) { return '<i style="background:' + css(i) + ';animation-delay:' + (i * 70) + 'ms"></i>'; }).join('');
  }
  // Cuadrícula animada (pantalla de carga): cada celda cambia de glifo y de color de la paleta
  function cuadricula(el, n) {
    n = n || 5; el.style.display = 'grid'; el.style.gridTemplateColumns = 'repeat(' + n + ',1fr)'; el.style.gap = '4px';
    var celdas = [], todos = COLORES.concat(EXTRA);
    for (var k = 0; k < n * n; k++) { var d = document.createElement('div'); d.style.cssText = 'aspect-ratio:1;transition:transform .35s cubic-bezier(.2,1.6,.4,1),opacity .35s'; el.appendChild(d); celdas.push(d); }
    function pon(d) { var g = Math.floor(Math.random() * 12), c = todos[Math.floor(Math.random() * todos.length)]; d.style.background = css(g, c); }
    celdas.forEach(pon);
    celdas[Math.floor(Math.random() * celdas.length)].style.background = css(0, COLORES[0]); // siempre al menos un Smile Orange
    var t = setInterval(function () {
      if (!document.body.contains(el)) { clearInterval(t); return; }
      for (var j = 0; j < 3; j++) { var d = celdas[Math.floor(Math.random() * celdas.length)]; d.style.transform = 'scale(.2)'; d.style.opacity = '0'; (function (d) { setTimeout(function () { pon(d); d.style.transform = ''; d.style.opacity = '1'; }, 220); })(d); }
    }, 260);
  }
  window.AWSB = { COLORES: COLORES, glifo: glifo, css: css, tira: tira, cuadricula: cuadricula };
})();
