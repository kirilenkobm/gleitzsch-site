(() => {
  const root = document.querySelector('.gallery');
  const dialog = document.querySelector('.photo-dialog');
  if (!root || !dialog) return;
  const heading = document.querySelector('.gallery-heading');
  const content = dialog.querySelector('.photo-dialog-content');
  const files = Array.from(root.querySelectorAll('.gallery-row > :is(a, button)'));
  const picture = file => file.querySelector('img');
  const filename = file => decodeURIComponent(picture(file).getAttribute('src').split('/').pop());
  const resolution = file => {
    const img = picture(file);
    return img.getAttribute('width') + ' × ' + img.getAttribute('height');
  };
  const make = (name, cls, text) => {
    const el = document.createElement(name);
    el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  // Pixel artwork is drawn on integer coordinates at the same scale as system controls.
  const glyphs = {
    photos: '<path fill="black" d="M1 6h2V5h8v1h2v1h16v16h-1v3H1z"/><path fill="olive" d="M2 6h9v1h2v1h15v14H2z"/><path fill="#ffff83" d="M3 7h7v1h2v1h15v13H3z"/><path fill="#000" d="M7 1h16v2h3v16H7z"/><path fill="#fff" d="M8 2h14v2h3v14H8z"/><path fill="navy" d="M10 4h11v1h2v10H10z"/><path fill="aqua" d="M11 5h9v1h2v7H11z"/><path fill="#ffff00" d="M17 6h3v3h-3z"/><path fill="green" d="M11 11h2V9h2v1h1v1h1v1h1v-1h2v-1h2v4H11z"/><path d="M1 25h1v-4h1v-4h1v-4h1v-1h26v4h-1v4h-1v4h-1v2H1z"/><path fill="olive" d="M2 25v-3h1v-4h1v-4h1v-1h25v2h-1v4h-1v4h-1v2Z"/><path fill="yellow" d="M3 24v-2h1v-4h1v-4h24v1h-1v4h-1v4h-1v1Z"/><path fill="white" d="M5 13h24v1H6v3H5v4H4v3H3v-3h1v-4h1z"/>',
    thumbnails: '<path d="M1 1h6v6H1zM9 1h6v6H9zM1 9h6v6H1zM9 9h6v6H9z"/><path fill="white" d="M2 2h4v4H2zM10 2h4v4h-4zM2 10h4v4H2zM10 10h4v4h-4z"/><path fill="navy" d="M3 3h3v3H3zM11 11h3v3h-3z"/><path fill="#ff00cd" d="M11 3h3v3h-3z"/><path fill="teal" d="M3 11h3v3H3z"/>',
    details: '<path fill="navy" d="M1 1h4v4H1zM1 6h4v4H1zM1 11h4v4H1z"/><path fill="white" d="M2 2h2v2H2zM2 7h2v2H2zM2 12h2v2H2z"/><path d="M6 2h9v1H6zM6 7h9v1H6zM6 12h9v1H6z"/>',
    prev: '<path d="M1 7h1V6h1V5h1V4h1V3h1V2h1v4h8v4H7v4H6v-1H5v-1H4v-1H3v-1H2V9H1z"/>',
    next: '<path transform="translate(16 0) scale(-1 1)" d="M1 7h1V6h1V5h1V4h1V3h1V2h1v4h8v4H7v4H6v-1H5v-1H4v-1H3v-1H2V9H1z"/>',
    close: '<path d="M2 3h3v1h1v1h1v1h2V5h1V4h1V3h3v1h-1v1h-1v1h-1v1h-1v2h1v1h1v1h1v1h1v1h-3v-1h-1v-1H9v-1H7v1H6v1H5v1H2v-1h1v-1h1v-1h1V9h1V7H5V6H4V5H3V4H2z"/>'
  };
  function glyph(name) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', name === 'photos' ? '0 0 32 28' : '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = glyphs[name];
    return svg;
  }
  const action = (name, label) => {
    const b = make('button', 'explorer-' + name);
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(glyph(name));
    return b;
  };
  const toolbar = make('div','explorer-toolbar');
  const grid = action('thumbnails','Thumbnails');
  const details = action('details','Details');
  grid.append('Thumbnails');
  details.append('Details');
  toolbar.append(grid,details,make('span','object-count', files.length + ' objects'));
  heading.before(toolbar);
  heading.prepend(glyph('photos'));

  const preview = make('div','explorer-preview');
  preview.setAttribute('aria-hidden','true');
  heading.append(preview);
  function showPreview(file) {
    if (!window.matchMedia('(min-width: 760px)').matches) return;
    const image = picture(file).cloneNode();
    image.alt = '';
    preview.replaceChildren(image,make('b','preview-name',filename(file)), make('span','preview-size',resolution(file)));
  }
  const columns = make('div','explorer-columns');
  columns.setAttribute('aria-hidden','true');
  for (const title of ['Name','Dimensions','Type']) columns.append(make('span','column',title));
  root.prepend(columns);
  function setView(list) {
    grid.setAttribute('aria-pressed',String(!list));
    details.setAttribute('aria-pressed',String(list));
    root.classList.toggle('explorer-details', list);
    columns.hidden = !list;
  }
  grid.onclick = () => setView(false);
  details.onclick = () => setView(true);
  setView(false);

  const dialogBar = dialog.querySelector('form');
  const close = dialogBar.querySelector('button');
  close.title = 'Close';
  close.setAttribute('aria-label','Close');
  close.append(glyph('close'));
  const title = make('strong','explorer-filename');
  dialogBar.prepend(glyph('photos'), title);
  const pager = make('div','explorer-pager');
  const prev = action('prev','Previous photo');
  const next = action('next','Next photo');
  const info = make('span','explorer-info');
  info.setAttribute('aria-live','polite');
  const number = make('span','explorer-position');
  pager.append(prev,next,number,info);
  dialog.append(pager);
  let current = 0;
  function showPhoto(index) {
    current = (index + files.length) % files.length;
    const file = files[current];
    const image = picture(file).cloneNode();
    image.loading = 'eager';
    dialog.style.setProperty('--photo-ratio',image.getAttribute('width') / image.getAttribute('height'));
    title.textContent = filename(file);
    info.textContent = image.alt;
    number.textContent = (current + 1) + ' / ' + files.length;
    content.replaceChildren(image);
    if (!dialog.open) dialog.showModal();
  }
  prev.onclick = () => showPhoto(current - 1);
  next.onclick = () => showPhoto(current + 1);
  dialog.addEventListener('keydown',e => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      showPhoto(current + (e.key === 'ArrowLeft' ? -1 : 1));
    }
  });
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) dialog.close();
  });
  files.forEach((file,index) => {
    file.title = picture(file).alt;
    file.setAttribute('aria-haspopup','dialog');
    const thumb = make('span','explorer-thumb');
    thumb.append(file.firstElementChild);
    file.append(thumb);
    file.append(make('span','explorer-name',filename(file)),make('span','explorer-dims',resolution(file)),
      make('span','explorer-type',filename(file).split('.').pop().toUpperCase()));
    file.addEventListener('mouseenter',()=>showPreview(file));
    file.addEventListener('focus',()=>showPreview(file));
    // Capture before the original single-photo handler. Modified link clicks keep their original destination.
    file.addEventListener('click', e => {
      if (file.matches('a') && (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      showPhoto(index);
    },true);
  });
})();
