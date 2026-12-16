
const PHOTO_PROXY='https://bnqusyqyiwycpgflifwx.supabase.co/functions/v1/photo-proxy/photo';
const photoCache={};
function initials(n){return n.replace(/[^A-Za-z ]/g,'').split(' ').filter(Boolean).slice(0,2).map(w=>w[0]).join('').toUpperCase();}
async function loadPhoto(el){
  const id=el.dataset.photo;const all=(typeof PLACES!=='undefined'?PLACES:[]).concat(typeof CITY_PLACES!=='undefined'?Object.values(CITY_PLACES).flatMap(c=>c.places):[]);const p=all.find(x=>String(x.id)===id);if(!p)return;
  el.innerHTML='<div class="mono">'+initials(p.name)+'</div>';
  const q=p.googlePlaceId?('googlePlaceId='+encodeURIComponent(p.googlePlaceId))
    :('name='+encodeURIComponent(p.name)+'&lat='+p.lat+'&lng='+p.lng+'&address='+encodeURIComponent(p.address||''));
  try{
    if(!photoCache[q])photoCache[q]=fetch(PHOTO_PROXY+'?'+q).then(r=>r.ok?r.json():null).catch(()=>null);
    const d=await photoCache[q];if(!d||!d.photoUrl)return;
    el.innerHTML='<img loading="lazy" src="'+d.photoUrl+'" alt="'+p.name+'">'
      +'<a class="credit" target="_blank" rel="noopener" href="'+(d.sourceUrl||'#')+'">Photo: '+(d.authorName||'Google Maps')+' · Google Maps</a>';
  }catch(e){}
}
const photoObs=new IntersectionObserver(es=>es.forEach(e=>{if(e.isIntersecting){photoObs.unobserve(e.target);loadPhoto(e.target);}}),{rootMargin:'300px'});
function watchPhotos(){document.querySelectorAll('[data-photo]:not([data-watched])').forEach(el=>{el.dataset.watched=1;photoObs.observe(el);});}
