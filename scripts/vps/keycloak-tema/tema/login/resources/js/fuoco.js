// Quando la pagina sta nel riquadro del portale (#188): intestazione ridotta, fuoco nel campo da compilare ed Esc che chiude il riquadro.
// Il messaggio al portale non porta dati (né codice né altro): dice solo "chiudi". Il portale accetta solo quello, e solo dal suo riquadro.
(function () {
  if (window.parent === window) return;
  document.documentElement.classList.add('in-riquadro');
  function fuoco() {
    var campo = document.getElementById('otp') || document.getElementById('password') || document.getElementById('username');
    if (campo) campo.focus();
  }
  window.addEventListener('load', fuoco);
  window.addEventListener('focus', fuoco);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') window.parent.postMessage({ tipo: 'portale-otp', esito: 'chiudi' }, '*');
  });
})();
