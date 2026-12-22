// La langue que la page déclare, démentie par le texte de l'article complet
// (relecture du lot G, idée I4 de la campagne 1.11.5-r3) : un gabarit figé sur
// `<html lang="en">` ne doit pas faire lire un billet français avec une voix
// anglaise. Seule une contradiction NETTE écarte la déclaration ; un texte
// court, mêlé, ou dans une langue que les mots-outils ne connaissent pas la
// laisse telle quelle. Rien n'est deviné : on écarte, on n'invente pas.
import { describe, it, expect } from 'vitest';
import { declaredLanguageContradicted } from './readingBody';

const p = (...paragraphs: string[]) => paragraphs.map((t) => `<p>${t}</p>`).join('\n');

const FRENCH = p(
  'Le gouvernement a présenté mardi un projet de loi qui doit encadrer l’usage des caméras dans les transports publics. Selon le ministre, le texte vise à rassurer les voyageurs sans porter atteinte aux libertés.',
  'Les associations de défense des droits numériques ont aussitôt dénoncé une mesure « disproportionnée ». Pour elles, cette surveillance n’a pas fait la preuve de son efficacité et ses garanties restent floues.',
  'Le débat au Parlement est prévu pour la fin du mois, mais plusieurs députés de la majorité ont déjà demandé des modifications sur la durée de conservation des images.',
);
const ENGLISH = p(
  'The company said on Tuesday that it would cut prices for its cloud storage plans, a move that analysts expect to put pressure on smaller competitors in the market.',
  'According to the announcement, the new plans will be available to existing customers from next month, and those who have already paid for a year will receive a partial refund.',
  'Critics have pointed out that the changes were made after a series of outages, which left thousands of users without access to their files for several hours.',
);
const GERMAN = p(
  'Die Bundesregierung hat am Mittwoch einen Gesetzentwurf vorgelegt, der den Ausbau der Windenergie an Land beschleunigen soll. Genehmigungsverfahren sollen künftig nicht mehr als zwei Jahre dauern.',
  'Kritiker aus den Ländern sehen darin einen Eingriff in ihre Planungshoheit. Auch Naturschutzverbände warnen, dass die Prüfung der Auswirkungen auf die Umwelt zu kurz kommen könnte.',
  'Der Bundestag wird sich nach der Sommerpause mit dem Entwurf befassen, und eine Mehrheit gilt als wahrscheinlich.',
);
const SPANISH = p(
  'El Ayuntamiento aprobó este jueves un plan para ampliar la red de carriles bici en los barrios del sur de la ciudad, una de las demandas más repetidas por los vecinos en los últimos años.',
  'Según el concejal de Movilidad, las obras comenzarán en otoño y se prolongarán durante unos dieciocho meses. La oposición criticó que el proyecto no incluya más aparcamientos seguros para las bicicletas.',
  'Las asociaciones de ciclistas celebraron la noticia, pero pidieron que el plan se acompañe de una reducción de la velocidad de los coches en las calles residenciales.',
);
const PORTUGUESE = p(
  'O governo anunciou nesta segunda-feira um pacote de medidas para conter a alta dos preços dos alimentos, que inclui a redução de impostos sobre produtos da cesta básica.',
  'Segundo o ministro da Fazenda, as medidas devem entrar em vigor ainda este mês e não terão impacto significativo nas contas públicas. Economistas, porém, questionam a eficácia do pacote.',
  'Os supermercados também foram chamados a colaborar com a iniciativa, mas a adesão será voluntária.',
);
const ITALIAN = p(
  'Il consiglio comunale ha approvato ieri sera il nuovo piano per il traffico, che prevede la chiusura del centro storico alle auto durante il fine settimana.',
  'Secondo il sindaco, la misura è necessaria per ridurre lo smog e rendere la città più vivibile. I commercianti della zona temono però un calo delle vendite e chiedono più parcheggi per i clienti.',
  'Il piano sarà sperimentato per sei mesi, e poi la giunta deciderà se renderlo definitivo.',
);
const JAPANESE = p(
  '政府は火曜日、公共交通機関での監視カメラの利用を規制する法案を発表した。大臣によると、この法案は利用者の安心を確保しつつ、自由を損なわないことを目的としている。',
  'デジタル権利団体はすぐにこの措置を「不釣り合い」だと批判した。',
);

describe('declaredLanguageContradicted — une déclaration nettement démentie par le texte', () => {
  it('un billet français sur une page qui se dit anglaise : démentie', () => {
    expect(declaredLanguageContradicted('en', FRENCH)).toBe(true);
    expect(declaredLanguageContradicted('en-US', FRENCH)).toBe(true);
  });
  it('allemand, espagnol déclarés en anglais : démentie', () => {
    expect(declaredLanguageContradicted('en', GERMAN)).toBe(true);
    expect(declaredLanguageContradicted('en', SPANISH)).toBe(true);
  });
  it('un article anglais déclaré anglais (avec ou sans région, casse comprise) : tenue', () => {
    expect(declaredLanguageContradicted('en', ENGLISH)).toBe(false);
    expect(declaredLanguageContradicted('en-GB', ENGLISH)).toBe(false);
    expect(declaredLanguageContradicted('EN', ENGLISH)).toBe(false);
  });
  it('chaque langue déclarée juste est tenue (fr, de, es, pt, it)', () => {
    expect(declaredLanguageContradicted('fr-FR', FRENCH)).toBe(false);
    expect(declaredLanguageContradicted('de', GERMAN)).toBe(false);
    expect(declaredLanguageContradicted('es-419', SPANISH)).toBe(false);
    expect(declaredLanguageContradicted('pt-BR', PORTUGUESE)).toBe(false);
    expect(declaredLanguageContradicted('it', ITALIAN)).toBe(false);
  });
  it('un texte court ne dit rien : la déclaration tient', () => {
    expect(declaredLanguageContradicted('en', '<p>Bonjour à tous, et merci.</p>')).toBe(false);
    expect(declaredLanguageContradicted('en', '<p>Voir la vidéo.</p><img src="a.png">')).toBe(false);
    expect(declaredLanguageContradicted('en', '')).toBe(false);
  });
  it('un article anglais qui cite un passage français reste anglais', () => {
    const mixed = ENGLISH + p('« Le gouvernement a présenté un projet de loi », said the minister in a statement.');
    expect(declaredLanguageContradicted('en', mixed)).toBe(false);
  });
  it('moitié anglais, moitié français : rien de net, la déclaration tient', () => {
    const half = p(
      'The council said that the plan was ready and that the work would start in the spring.',
      'Le conseil a dit que le plan était prêt et que les travaux commenceraient au printemps pour les habitants.',
    );
    expect(declaredLanguageContradicted('en', half)).toBe(false);
  });
  it('une langue d’écriture latine déclarée sur un texte japonais : démentie', () => {
    expect(declaredLanguageContradicted('en', JAPANESE)).toBe(true);
  });
  it('une langue que les mots-outils ne connaissent pas n’est jamais jugée', () => {
    expect(declaredLanguageContradicted('ja', ENGLISH)).toBe(false);
    expect(declaredLanguageContradicted('sv', FRENCH)).toBe(false);
    expect(declaredLanguageContradicted('ar', FRENCH)).toBe(false);
  });
  it('du code dans un article anglais ne le dément pas', () => {
    const code = ENGLISH + '<pre><code>const x = await fetch(url); if (!x.ok) throw new Error("boom");</code></pre>';
    expect(declaredLanguageContradicted('en', code)).toBe(false);
  });
});
