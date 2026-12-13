(() => {
  const $ = sel => document.querySelector(sel);
  const task = $('.taskbar [data-open]');
  let saved = 0;
  function showWindow(hidden, closed = false) {
    if (hidden) saved = scrollY;
    document.body.classList.toggle('minimized',hidden);
    document.body.classList.toggle('closed',closed);
    if (!hidden) window.scrollTo(0,saved);
    (hidden ? (closed ? $('#desktop button') : task) : $('.wordmark')).focus({preventScroll:true});
  }
  $('#min').onclick = () => showWindow(true);
  $('#close').onclick = () => showWindow(true,true);
  $('#max').onclick = e => {
    const wide = document.body.classList.toggle('maximized');
    e.currentTarget.setAttribute('aria-label',wide ? 'Restore size' : 'Maximize');
  };
  $('#desktop [data-open]').onclick = () => showWindow(false);
  task.onclick = () => showWindow(!document.body.classList.contains('minimized'));
  const menu=$('.menu'), start=$('#start');
  function openMenu(open) {
    menu.hidden=!open;
    start.setAttribute('aria-expanded',String(open));
  }
  document.addEventListener('click',e=>openMenu(start.contains(e.target) && menu.hidden));
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !menu.hidden){openMenu(false);start.focus()}
  });
  const clock=()=>{$('.taskbar time').textContent=new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})};
  clock();
  setInterval(clock,10000);

  if(!$('.reader'))return;
  const sidebar=$('#topics'), keyword=$('#keyword'), results=$('#results');
  const narrow=matchMedia('(max-width:760px)');
  const topics=[];
  const compact=s=>s.replace(/\s+/g,' ').trim();
  const link=(target,name,symbol)=>{
    const a=document.createElement('a');
    a.href='#'+target.id;
    const image=document.createElementNS('http://www.w3.org/2000/svg','svg');
    image.classList.add('icon');
    image.setAttribute('aria-hidden','true');
    const use=document.createElementNS(image.namespaceURI,'use');
    use.setAttribute('href','#i-'+symbol);
    image.appendChild(use);
    const label=document.createElement('span');
    label.textContent=name;
    a.append(image,label);
    a.onclick=()=>{
      if(narrow.matches)showPanel(false);
      target.tabIndex=-1;
      target.focus({preventScroll:true});
    };
    return a;
  };
  function addTopic(target,name,level,content) {
    if(!target.id)target.id='topic-'+topics.length;
    const item=link(target,name,level===0?'help':level===1?'folder':'page');
    item.className='level-'+level;
    $('#tree').appendChild(item);
    topics.push({target,name,item,content:compact(content).toLowerCase()});
  }
  const doc=$('.reader .document');
  const heading=doc.querySelector('h1');
  const intro=Array.from(doc.children).filter(x=>!x.matches('section')).map(x=>x.textContent).join(' ');
  addTopic(heading,compact(heading.textContent),0,intro);
  for(const section of doc.querySelectorAll('section')){
    const title=section.querySelector('h2');
    if(!title)continue;
    const entries=section.querySelectorAll('.help-steps h3,dt');
    const text=entries.length?Array.from(section.children).filter(x=>x.matches('p,h2')).map(x=>x.textContent).join(' '):section.textContent;
    addTopic(section.id?section:title,compact(title.textContent),1,text);
    for(const entry of entries){
      const key=entry.cloneNode(true);
      key.querySelector('small')?.remove();
      const target=entry.closest('li,.help-control') || entry;
      const body=target===entry?entry.textContent+' '+entry.nextElementSibling.textContent:target.textContent;
      addTopic(target,compact(key.textContent),2,body);
    }
  }
  if(doc.querySelectorAll('.note').length) {
    const notes=Array.from(doc.querySelectorAll('.note'));
    topics[0].content=heading.textContent.toLowerCase();
    for(const note of notes)addTopic(note,compact(note.textContent).split(' ').slice(0,5).join(' ')+'…',1,note.textContent);
  }
  function search(){
    const term=keyword.value.trim().toLowerCase();
    const matches=topics.filter(row=>row.content.includes(term));
    results.replaceChildren(...matches.map(t=>link(t.target,t.name,'page')));
    if(!matches.length)results.textContent='No matching topics.';
  }
  function showPanel(open,view=$('#tree').hidden?'search':'contents'){
    sidebar.hidden=!open;
    $('#contents').setAttribute('aria-expanded',String(open && view==='contents'));
    $('#search').setAttribute('aria-expanded',String(open && view==='search'));
    $('#browse').setAttribute('aria-expanded',String(open));
    $('#browse span').textContent=open?'Hide':'Show';
    $('#tree').hidden=view==='search';
    $('#find').hidden=view!=='search';
    $('#contents-tab').setAttribute('aria-pressed',String(view==='contents'));
    $('#search-tab').setAttribute('aria-pressed',String(view==='search'));
    if(open && view==='search'){search();keyword.focus({preventScroll:true});}
  }
  for(const view of ['contents','search']) {
    $('#'+view+'-tab').onclick=()=>showPanel(true,view);
    $('#'+view).onclick=e=>showPanel(!narrow.matches || e.currentTarget.getAttribute('aria-expanded')!=='true',view);
  }
  $('#print').onclick=()=>window.print();
  $('#browse').onclick=()=>showPanel(sidebar.hidden);
  keyword.oninput=search;
  keyword.onkeydown=e=>{
    if(e.key==='Enter')results.querySelector('a')?.click();
    if(e.key==='Escape')showPanel(!narrow.matches,'contents');
  };
  function activeTopic(){
    const active=topics.filter(t=>t.target.getBoundingClientRect().top<=112).pop() || topics[0];
    const current=$('#tree a[aria-current]');
    if(current===active.item)return;
    current?.removeAttribute('aria-current');
    active.item.setAttribute('aria-current','location');
  }
  showPanel(!narrow.matches);
  narrow.addEventListener('change',()=>showPanel(!narrow.matches));
  addEventListener('scroll',activeTopic,{passive:true});
  addEventListener('resize',activeTopic);
  activeTopic();
})();
