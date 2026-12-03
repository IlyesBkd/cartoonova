// Isolated test loader: map deployment paths to this checkout, never read a real profile.
import {registerHooks} from 'node:module';
registerHooks({resolve(spec,context,next){
 if(spec.startsWith('/home/hermes/projects/cartoonova/'))return next(new URL('../'+spec.slice('/home/hermes/projects/cartoonova/'.length),import.meta.url).href,context);
 if(spec==='/home/hermes/.hermes/profiles/cartoonova/scripts/notification-translation.mjs')return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(`import {DatabaseSync} from 'node:sqlite';export const openQueue=p=>new DatabaseSync(p);export const resolveInstructions=async()=>({ready:false});`)};
 return next(spec,context);
}});
