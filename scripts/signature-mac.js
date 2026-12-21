// Appelé par electron-builder après l'assemblage (« afterPack » de package.json).
// Mac sans certificat Apple : signature locale (« ad hoc »). Sans elle, un Mac Apple Silicon
// affiche « Ednid Factory est endommagé » et ne propose même pas « Ouvrir quand même ».
// Avec un certificat (variable CSC_LINK), electron-builder signe lui-même ensuite.
// Windows : ne fait rien.
'use strict';
const path = require('path');
const { execFileSync } = require('child_process');

exports.default = async function signatureMac(context) {
  if (context.electronPlatformName !== 'darwin' || process.env.CSC_LINK) return;
  const app = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app], { stdio: 'inherit' });
  console.log(`  • signature locale (sans compte Apple) : ${path.basename(app)}`);
};
