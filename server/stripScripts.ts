/**
 * Retrait des scripts d'une page, au fil du téléchargement (#43).
 *
 * Des pages d'actualité ordinaires (iamexpat.ch) pèsent 2,1 à 2,3 Mo, dont
 * ~96 % de scripts : l'article lui-même tient en ~80 Ko. Le plafond d'analyse
 * (2 Mo, `MAX_HTML_BYTES` dans `routes/extract.ts`) les refusait toutes.
 * Les scripts ne servent pas à l'extraction (`server/extract.ts` les écarte),
 * sauf le JSON-LD, d'où vient le texte de repli : lui est gardé.
 *
 * Le travail se fait sur les octets, lus un par caractère (latin1) : les
 * balises sont en ASCII dans toutes les pages que l'on sait décoder hors
 * UTF-16, et chaque octet gardé ressort tel quel, avant le décodage. Une page
 * UTF-16 ne montre aucune balise ici : rien n'est retiré, elle reste au
 * plafond comme avant.
 *
 * Ce qui reste hors de portée, faute de suivre tout l'analyseur HTML : un
 * `<script` écrit en clair dans une valeur d'attribut ou dans `<textarea>`
 * ouvre un script. C'est le prix d'un passage linéaire et sans mémoire.
 */

/**
 * Attente maximale d'une fin de balise (`>`). Au-delà, `overflowed` : une
 * balise de 64 Ko n'existe pas sur une vraie page, et l'attente relue à chaque
 * morceau rendrait le retrait quadratique sur une page piégée.
 */
export const STRIP_MAX_PENDING = 64 * 1024;

const OPEN = /<(?:!--|script[\s/>])/gi;
const CLOSE = /<\/script[\s/>]/gi;
const JSON_LD = /ld\+json/i;

/** Longueurs de `<script` + 1 et de `</script` + 1 : ce qu'une fin de morceau peut couper. */
const OPEN_HOLD = 8;
const CLOSE_HOLD = 9;

type Mode = 'text' | 'comment' | 'script';

export class ScriptStripper {
  private mode: Mode = 'text';
  private keepScript = false;
  /** Premier tour d'un commentaire : `<!-->` le ferme aussitôt. */
  private commentFrom = 0;
  private pending = '';
  private readonly out: Buffer[] = [];
  keptBytes = 0;
  overflowed = false;

  push(chunk: Uint8Array): void {
    if (this.overflowed) return;
    this.pending += Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength).toString('latin1');
    this.run(false);
    if (this.pending.length > STRIP_MAX_PENDING) this.overflowed = true;
  }

  finish(): Buffer {
    if (!this.overflowed) this.run(true);
    return Buffer.concat(this.out);
  }

  private emit(s: string): void {
    if (!s) return;
    this.out.push(Buffer.from(s, 'latin1'));
    this.keptBytes += s.length;
  }

  private run(final: boolean): void {
    const s = this.pending;
    let i = 0;
    for (;;) {
      if (this.mode === 'text') {
        OPEN.lastIndex = i;
        const m = OPEN.exec(s);
        if (!m) {
          const lt = s.lastIndexOf('<');
          const end = !final && lt >= i && s.length - lt < OPEN_HOLD ? lt : s.length;
          this.emit(s.slice(i, end));
          i = end;
          break;
        }
        if (m[0] === '<!--') {
          this.emit(s.slice(i, m.index));
          i = m.index;
          this.commentFrom = m.index + 2;
          this.mode = 'comment';
          continue;
        }
        const gt = s.indexOf('>', m.index);
        if (gt < 0) {
          // Balise ouvrante coupée : la suite décidera. À la fin, elle ne
          // ferme rien, et ce qui la suit n'est que du script.
          this.emit(s.slice(i, m.index));
          i = final ? s.length : m.index;
          break;
        }
        this.emit(s.slice(i, m.index));
        this.keepScript = JSON_LD.test(s.slice(m.index, gt));
        if (this.keepScript) this.emit(s.slice(m.index, gt + 1));
        i = gt + 1;
        this.mode = 'script';
      } else if (this.mode === 'comment') {
        const end = s.indexOf('-->', Math.max(i, this.commentFrom));
        if (end < 0) {
          const keep = final ? s.length : Math.max(i, s.length - 2);
          this.emit(s.slice(i, keep));
          i = keep;
          this.commentFrom = 0;
          break;
        }
        this.emit(s.slice(i, end + 3));
        i = end + 3;
        this.mode = 'text';
      } else {
        CLOSE.lastIndex = i;
        const m = CLOSE.exec(s);
        const gt = m ? s.indexOf('>', m.index) : -1;
        if (!m || gt < 0) {
          let end = s.length;
          if (!final) {
            if (m) end = m.index;
            else {
              const lt = s.lastIndexOf('<');
              if (lt >= i && s.length - lt < CLOSE_HOLD) end = lt;
            }
          }
          if (this.keepScript) this.emit(s.slice(i, end));
          i = end;
          break;
        }
        if (this.keepScript) this.emit(s.slice(i, gt + 1));
        i = gt + 1;
        this.mode = 'text';
      }
    }
    this.pending = s.slice(i);
  }
}
