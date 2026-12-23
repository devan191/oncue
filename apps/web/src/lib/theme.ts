/** Runs before the first paint, so a dark page never flashes white. */
export const THEME_SCRIPT = `try{var t=JSON.parse(localStorage.getItem('interject:settings')||'{}').theme;if(t==='light'||t==='dark')document.documentElement.dataset.theme=t}catch(e){}`;
