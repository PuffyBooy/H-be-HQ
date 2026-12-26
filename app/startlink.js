// Gibt einen einmaligen Link aus, über den man das Passwort setzt.
import { neuerStartcode } from './lib/anmeldung.js';

console.log(`https://hq.${process.env.DOMAIN}/#/start/${neuerStartcode(process.env.DATEN ?? '/data')}`);
