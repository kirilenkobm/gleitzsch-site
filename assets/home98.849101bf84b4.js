const el=selector=>document.querySelector(selector);
const task=el('.taskbar [data-open]');
let scrollTop=0;
const toggleWindow=(hidden,closed=false)=>{
  if(hidden)scrollTop=window.scrollY;
  document.body.classList.toggle('minimized',hidden);
  document.body.classList.toggle('closed',closed);
  if(!hidden){window.scrollTo(0,scrollTop);el('.wordmark').focus({preventScroll:true});}
  else {video.pause();(closed?el('#desktop button'):task).focus();}
};
el('#min').onclick=()=>toggleWindow(true);
el('#close').onclick=()=>toggleWindow(true,true);
el('#max').onclick=e=>{
  const wide=document.body.classList.toggle('maximized');
  e.currentTarget.setAttribute('aria-label',wide?'Restore size':'Maximize');
};
el('#desktop [data-open]').onclick=()=>toggleWindow(false);
task.onclick=()=>toggleWindow(!document.body.classList.contains('minimized'));
const menu=el('.menu');
const start=el('#start');
function showMenu(open){
  menu.hidden=!open;
  start.setAttribute('aria-expanded',String(open));
}
document.addEventListener('click',e=>showMenu(start.contains(e.target)&&menu.hidden));
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!menu.hidden){showMenu(false);start.focus();}});
document.querySelectorAll('a[href="#availability"]').forEach(a=>a.addEventListener('click',()=>{
  if(document.body.classList.contains('minimized'))toggleWindow(false);
  el('#android').open=true;
}));
if(location.hash==="#availability")el("#android").open=true;
const clock=()=>{el('time').textContent=new Date().toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit'})};
clock();
setInterval(clock,10000);

const slider=el('.player input'),toggle=el('#toggle');
function playback(){
  toggle.setAttribute('aria-label',video.paused?'Play':'Pause');
  toggle.querySelector('use').setAttribute('href',video.paused?'#i-play':'#i-pause');
}
function progress(){
  slider.value=video.currentTime/video.duration || 0;
  let time=Math.floor(video.currentTime);
  el('.player output').value=Math.floor(time/60)+':'+String(time%60).padStart(2,'0');
}
function play(){
  video.play().catch(()=>{video.controls=true;el('.player').hidden=true});
}
slider.oninput=()=>{if(Number.isFinite(video.duration))video.currentTime=+slider.value*video.duration};
toggle.onclick=()=>video.paused?play():video.pause();
el('#stop').onclick=()=>{video.pause();video.currentTime=0};
video.onclick=()=>{if(!video.controls)toggle.click()};
video.onplay=video.onpause=playback;
video.ontimeupdate=progress;
const full=el('#expand');
full.hidden=!document.fullscreenEnabled&&!video.webkitEnterFullscreen;
full.onclick=async()=>{
  if(document.fullscreenEnabled){
    try{await video.requestFullscreen();return;}catch{}
  }
  if(video.webkitEnterFullscreen)video.webkitEnterFullscreen();
};
document.addEventListener('fullscreenchange',()=>video.controls=!!document.fullscreenElement);
video.controls=false;
el('.player').hidden=false;
playback();
progress();
