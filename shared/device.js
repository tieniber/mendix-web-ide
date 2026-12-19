// The device a page preview or structure is drawn for, kept in this browser (localStorage). Each
// front end says under which key, and which device it starts on and what it calls them. A browser
// that refuses storage (private mode) gets the default every time.
export const DEVICES = { phone: [390, 844], tablet: [768, 1024], desktop: [1280, 800] };

let conf = { key: 'mxide.pvDevice', fallback: 'phone', names: [['phone', 'Phone'], ['tablet', 'Tablet'], ['desktop', 'Desktop']] };
export const setDevicePrefs = (c) => { conf = { ...conf, ...c }; };

export const savedDevice = () => {
  let d = null;
  try { d = localStorage.getItem(conf.key); } catch { /* private mode */ }
  return Object.hasOwn(DEVICES, d) ? d : conf.fallback;
};
export const saveDevice = (d) => { try { localStorage.setItem(conf.key, d); } catch { /* private mode */ } };
export const deviceButtons = () => conf.names.map(([k, n]) => `<button data-dev="${k}" title="${n} profile">${n}</button>`).join('');
