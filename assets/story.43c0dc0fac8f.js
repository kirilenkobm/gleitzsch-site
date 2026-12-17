(() => {
  const root = document.querySelector('#main');
  const sections = [...root.querySelectorAll('section')];
  const contents = root.querySelector('.contents');
  const chapters = root.querySelector('.chapters');
  const back = chapters.querySelector('[data-back]');
  const forward = chapters.querySelector('[data-forward]');
  const print = root.querySelector('.print');

  print.hidden = false;
  print.onclick = () => window.print();

  function setChapter() {
    const current = sections.filter(s => s.getBoundingClientRect().top <= innerHeight / 3).pop() || sections[0];
    const anchor = contents.querySelector('[href="#' + current.id + '"]');
    if (anchor.hasAttribute('aria-current')) return;
    contents.querySelector('[aria-current]')?.removeAttribute('aria-current');
    anchor.setAttribute('aria-current', 'location');
    const position = sections.indexOf(current);
    back.disabled = position === 0;
    forward.disabled = position === sections.length - 1;
    chapters.querySelector('span').textContent = (position + 1) + ' / ' + sections.length;
    back.onclick = () => { location.hash = sections[position - 1].id; };
    forward.onclick = () => { location.hash = sections[position + 1].id; };
  }
  chapters.hidden = false;
  setChapter();
  addEventListener('scroll', setChapter, { passive: true });
  addEventListener('resize', setChapter);
  document.addEventListener('click', event => {
    if (!contents.contains(event.target) || event.target.closest('a')) contents.open = false;
  });
  document.addEventListener('keydown', event => {
    if (contents.open && event.key === 'Escape') {
      contents.open = false;
      contents.querySelector('summary').focus();
    }
  });
  document.addEventListener('focusin', event => {
    if (!contents.contains(event.target)) contents.open = false;
  });

  const dialog = root.querySelector('.viewer');
  const pictures = [...root.querySelectorAll('.plate')];
  let index = 0;
  function show(n) {
    index = (n + pictures.length) % pictures.length;
    const source = pictures[index].querySelector('img');
    const image = dialog.querySelector('img');
    image.alt = source.alt;
    image.src = source.src;
    dialog.querySelector('#picture-name').textContent = source.src.split('/').pop();
    dialog.querySelector('.viewer-bar span').textContent = (index + 1) + ' / ' + pictures.length;
  }
  if (typeof dialog.showModal === 'function') {
    pictures.forEach((link, i) => link.addEventListener('click', event => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show(i);
      dialog.showModal();
    }));
    dialog.querySelector('[data-dismiss]').onclick = () => dialog.close();
    dialog.querySelector('[data-prev]').onclick = () => show(index - 1);
    dialog.querySelector('[data-next]').onclick = () => show(index + 1);
    dialog.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft') show(index - 1);
      if (event.key === 'ArrowRight') show(index + 1);
    });
    dialog.addEventListener('click', event => {
      if (event.target === dialog) dialog.close();
    });
  }

  const clip = root.querySelector('video');
  const controls = root.querySelector('.transport');
  const button = controls.querySelector('button');
  const slider = controls.querySelector('input');
  const output = controls.querySelector('output');
  const clock = seconds => Math.floor(seconds/60) + ':' + String(Math.floor(seconds%60)).padStart(2, '0');
  function label() {
    button.querySelector('use').setAttribute('href', clip.paused ? '#i-play' : '#i-pause');
    button.querySelector('span').textContent = clip.paused ? 'Play' : 'Pause';
  }
  function toggle() {
    if (!clip.paused) return clip.pause();
    clip.play().catch(() => {
      controls.hidden = true;
      clip.controls = true;
    });
  }
  button.onclick = toggle;
  clip.onclick = () => { if (!clip.controls) toggle(); };
  clip.onplay = clip.onpause = label;
  clip.onloadedmetadata = () => {
    slider.max = clip.duration;
    slider.disabled = false;
  };
  clip.ontimeupdate = () => {
    slider.value = clip.currentTime;
    output.value = clock(clip.currentTime);
    slider.setAttribute('aria-valuetext',output.value);
  };
  slider.oninput = () => { clip.currentTime = Number(slider.value); };
  document.addEventListener('visibilitychange', () => { if (document.hidden) clip.pause(); });
  document.addEventListener('click', () => {
    if (document.body.classList.contains('minimized')) clip.pause();
  });
  clip.controls = false;
  controls.hidden = false;
})();
