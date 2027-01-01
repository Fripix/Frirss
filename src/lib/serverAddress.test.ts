import { describe, it, expect } from 'vitest';
import { serverAddress } from './serverAddress';

/* L'adresse de FreshRSS se tapait avec son « https:// », sinon le navigateur
 * refusait le formulaire sans dire pourquoi. */
describe('adresse d’un serveur FreshRSS — le schéma se met tout seul', () => {
  it.each([
    ['rss.example.com', 'https://rss.example.com'],
    ['  rss.example.com/freshrss \n', 'https://rss.example.com/freshrss'],
    ['rss.example.com:8443', 'https://rss.example.com:8443'],
    ['//rss.example.com', 'https://rss.example.com'],
    ['203.0.113.7', 'https://203.0.113.7'],
  ])('%j : https', (typed, sent) => { expect(serverAddress(typed)).toBe(sent); });

  // Ces adresses ne sortent pas du réseau local, et n'ont presque jamais de
  // certificat : en https, FreshRSS n'y répondrait pas.
  it.each([
    'localhost:8080', 'freshrss', 'freshrss:80/i', '127.0.0.1', '10.1.2.3:8080', '172.20.0.4', '192.168.1.20:8080/freshrss',
    '[::1]:8080', '[fd00::5]', 'nas.local:8080', 'rss.lan', 'rss.home.arpa', 'rss.internal',
  ])('%s : http, réseau local', (typed) => { expect(serverAddress(typed)).toBe(`http://${typed}`); });

  it.each(['http://rss.example.com', 'https://192.168.1.20', 'HTTP://Rss.Example.com', 'https:rss.example.com'])(
    '%s : un schéma tapé n’est pas touché', (typed) => { expect(serverAddress(typed)).toBe(typed); });

  it('des noms publics qui ressemblent à une adresse locale restent en https', () => {
    for (const host of ['10.example.com', 'local.example.com', '172.32.0.1', 'lan.fr']) expect(serverAddress(host)).toBe(`https://${host}`);
  });

  it('vide reste vide, illisible garde ce qui a été tapé', () => {
    expect(serverAddress('   ')).toBe('');
    expect(serverAddress('mon serveur')).toBe('https://mon serveur');
  });
});
