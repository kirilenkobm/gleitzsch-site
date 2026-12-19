(() => {
  const panel = document.getElementById('router-feedback');
  const status = document.getElementById('router-status');
  const editor = document.getElementById('editor-frame');
  if (!panel || !status || !editor) return;
  const close = document.createElement('button');
  close.type = 'button';
  close.id = 'dismiss-error';
  close.setAttribute('aria-label', 'Close error');
  close.textContent = '×';
  panel.append(close);
  function dismiss() {
    if (panel.hidden || !status.classList.contains('error')) return;
    panel.hidden = true;
    editor.focus();
  }
  close.addEventListener('click', dismiss);
  panel.addEventListener('keydown', event => { if (event.key === 'Escape') dismiss(); });
  new MutationObserver(() => {
    if (!panel.hidden && status.classList.contains('error')) close.focus({preventScroll: true});
  }).observe(status, { attributes: true, attributeFilter: ['class','hidden'], childList: true });
})();
