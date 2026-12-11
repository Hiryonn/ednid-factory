// Comptes et amis : le launcher utilise le même projet Supabase que Midcord
// (même compte, mêmes amis). La clé "anon public" est faite pour être intégrée
// aux applications : ce sont les règles de sécurité de la base qui protègent les données.
// Lu aussi par le processus principal (require), pour les rapports de plantage.
(function (config) {
  if (typeof window !== 'undefined') window.EDNID_CONFIG = config;
  if (typeof module !== 'undefined' && module.exports) module.exports = config;
})({
  supabaseUrl: 'https://waldhuqnmvgswzvljzgg.supabase.co',
  supabaseAnonKey:
    'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6IndhbGRodXFubXZnc3d6dmxqemdnIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTU5NjYyMzIsImV4cCI6MjExMTU0MjIzMn0.L0Y5Hu1PXWlLUI9dVfbd-evJXAwPPwPQCETVmwhIoOA',
});
