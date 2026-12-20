const map = new Map();
function check(key, ms) { const now=Date.now(); const last=map.get(key)||0; const remaining=ms-(now-last); if(remaining>0) return remaining; map.set(key,now); return 0; }
function reset(key){map.delete(key)}
function cleanup(){const now=Date.now(); for(const [k,v] of map) if(now-v>86400000) map.delete(k)}
setInterval(cleanup, 3600000).unref();
module.exports={check,reset};
