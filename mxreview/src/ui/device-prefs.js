// The devices in Studio Pro's names for the profiles, Web first and by default. Its own key: a
// phone default stored by the web IDE does not carry over.
import { setDevicePrefs } from '../../../shared/device.js';

setDevicePrefs({ key: 'mxreview.pvDevice', fallback: 'desktop', names: [['desktop', 'Web'], ['tablet', 'Tablet'], ['phone', 'Mobile']] });
