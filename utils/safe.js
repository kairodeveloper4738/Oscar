function clamp(n,min,max){return Math.min(max,Math.max(min,n));}
function truncate(s,max=1024){s=String(s??'');return s.length>max?s.slice(0,max-1)+'…':s;}
function escape(s){return String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function userName(user){return user?.globalName||user?.username||'Unknown User';}
module.exports={clamp,truncate,escape,userName};
