/**
 * Un hôte du réseau local : nom sans point (`localhost`, un conteneur), suffixe
 * réservé aux réseaux privés, adresse IP privée.
 */
function isLocalHost(host: string): boolean {
  if (host.startsWith('[')) return /^\[(::1\]|f[cd]|fe[89ab])/.test(host);
  if (!host.includes('.') || /\.(local|lan|internal|home\.arpa|localhost)$/.test(host)) return true;
  return /^(127|10|192\.168|169\.254|172\.(1[6-9]|2\d|3[01]))(\.\d+)+$/.test(host);
}

/**
 * L'adresse de FreshRSS telle qu'elle part : sans espaces autour, et avec un
 * schéma si l'on n'en a pas tapé. `https` pour tout ce qui passe par Internet,
 * le mot de passe d'API compris. `http` sur le réseau local : presque aucun
 * serveur n'y a de certificat, et `localhost:8080` ne répondrait pas en `https`.
 * Un schéma tapé n'est jamais changé, et le champ montre le résultat.
 */
export function serverAddress(typed: string): string {
  const address = typed.trim();
  if (!address || /^(https?:|[a-z][a-z0-9+.-]*:\/\/)/i.test(address)) return address;
  const bare = address.replace(/^\/+/, '');
  let host = '';
  try { host = new URL(`http://${bare}`).hostname; } catch { /* le serveur le refusera, avec son message */ }
  return `${host && isLocalHost(host) ? 'http' : 'https'}://${bare}`;
}
