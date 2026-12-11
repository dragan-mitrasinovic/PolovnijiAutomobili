import { compareVersions } from './version';

export interface Release {
  version: string;
  /** YYYY-MM-DD */
  date: string;
  title: string;
  changes: string[];
}

/** Newest first. Keep it in sync with package.json and CHANGELOG.md (changelog.test.ts checks both). */
export const CHANGELOG: readonly Release[] = [
  {
    version: '1.0.16',
    date: '2026-12-11',
    title: 'Blaže prema sajtu',
    changes: [
      '🐢 Prikupljanje oglasa je sporije i ravnomernije, da što manje opterećuje polovniautomobili.com: noću se proverava trećina marki, pa se cene oglasa koje niko ne prati osvežavaju svaka tri dana.',
      '🗑️ Oglas koga nema u dva noćna prolaza za redom smatra se uklonjenim. Omiljeni oglasi i alarmi se i dalje proveravaju svakog sata.',
    ],
  },
  {
    version: '1.0.15',
    date: '2026-12-09',
    title: 'Obaveštenje o pauzi',
    changes: ['⏸️ Kada je prikupljanje oglasa pauzirano, na vrhu aplikacije stoji obaveštenje da novi oglasi i promene cena trenutno ne stižu.'],
  },
  {
    version: '1.0.14',
    date: '2026-12-09',
    title: 'Istorija kolektora',
    changes: [
      '📈 Admin strana ima istoriju kolektora: grafikon zahteva prema polovniautomobili.com po satima (u redu, odbijeni, greške), vreme kada je bio u problemu ili pauziran, i spisak događaja sa detaljima svakog odbijanja.',
      '📧 Mejl kada nas polovniautomobili.com odbija sada sadrži brojeve za poslednji sat i detalje poslednjeg odbijanja.',
    ],
  },
  {
    version: '1.0.13',
    date: '2026-12-07',
    title: 'Više mesta na velikom ekranu',
    changes: [
      '🖥️ Na računaru su filteri pretrage stalno vidljivi sa leve strane i primenjuju se odmah, a oglasi idu po dva u redu. Na telefonu je sve isto.',
      '🔁 Slike oglasa idu u krug: posle poslednje dolazi prva, a pre prve poslednja.',
      '📰 Feed više nema rok od 14 dana: prikazuje sve automobile na prodaju iz tvojih pretraga, najnovije prve, i učitava dalje dok skroluješ.',
    ],
  },
  {
    version: '1.0.12',
    date: '2026-12-02',
    title: 'Piši nam',
    changes: ['💬 Na dnu profila je novo polje „Predlozi i komentari“: pošalji ideju, predlog za poboljšanje, problem ili bilo kakav komentar. Poruka stiže mejlom, a odgovor stiže na tvoj mejl.'],
  },
  {
    version: '1.0.11',
    date: '2026-12-01',
    title: 'Suzi poređenje cene',
    changes: [
      '🎛️ U delu „Cena u odnosu na tržište“ na oglasu biraš sa čime se auto poredi: brzi filteri (isto godište, samo automatik ili manuelni, isto gorivo i karoserija, slična kilometraža ili snaga) ili „Prilagodi“ za sve filtere koji imaju smisla. Važi samo za taj oglas.',
      '📊 „Otvori u tržištu“ otvara analizu tržišta sa istim filterima.',
    ],
  },
  {
    version: '1.0.10',
    date: '2026-12-01',
    title: 'Naziv prati filtere',
    changes: ['🏷️ Kad izmeniš filtere sačuvane pretrage, automatski naziv se menja sa njima. Naziv koji si sam dao ostaje.'],
  },
  {
    version: '1.0.9',
    date: '2026-12-01',
    title: 'Tržište po tvojim filterima',
    changes: [
      '📊 Tržište sada prima sve filtere iz pretrage, ne samo marku i model: npr. samo automatik, dizel ili do 150.000 km, za više marki ili za celo tržište.',
      '🔎 „Analiziraj tržište“ u pretrazi i u meniju sačuvane pretrage otvara tržište sa istim filterima.',
    ],
  },
  {
    version: '1.0.8',
    date: '2026-12-01',
    title: 'Prodati automobili nestaju na vreme',
    changes: [
      '🏁 Prodati i obrisani oglasi se sada beleže kao uklonjeni, pa ih nema u pretrazi i statistika tržišta je tačnija.',
      '🔄 Oglasi sa „može zamena“ se više ne proveravaju iznova bez razloga, pa nove promene stižu brže.',
    ],
  },
  {
    version: '1.0.7',
    date: '2026-11-30',
    title: 'Feed: sve tvoje pretrage na jednom mestu',
    changes: [
      '📰 Novi tab Feed: novi automobili iz svih tvojih sačuvanih pretraga u jednoj listi, najnoviji prvi. Ono što je stiglo od tvoje poslednje posete je označeno, a broj na tabu kaže koliko te čeka. Pretrage koje ne želiš u feedu isključiš dugmetom „Pretrage“.',
      '👆 Prevlačenje slika: koliko god jako prevučeš, ideš tačno na sledeću sliku, bez preletanja i vraćanja nazad.',
      '🌗 Prekidač teme menja sve odjednom, i dugme za Google prijavu.',
      '📧 Pozivnica sada stiže drugaru mejlom, čim je admin napravi.',
      '✏️ Sačuvane pretrage mogu da se menjaju: „Izmeni filtere“ je otvara u pretrazi, promeniš filtere i sačuvaš. Alarmi posle toga stižu za oglase koji se pojave od tada.',
    ],
  },
  {
    version: '1.0.6',
    date: '2026-11-29',
    title: 'Bolje slike',
    changes: [
      '🖼️ Brojač slika sada prati sliku koju gledaš, i na oglasu i preko celog ekrana.',
      '👆 Jedno prevlačenje prstom = jedna slika, koliko god jako prevučeš.',
      '🖥️ Na računaru: strelice levo/desno i Esc rade odmah, dugmad sa strelicama na slikama, a stranica iza slika se više ne pomera.',
    ],
  },
  {
    version: '1.0.5',
    date: '2026-11-29',
    title: 'Novo sortiranje',
    changes: ['↕️ Sortiranje se bira iz panela u stilu aplikacije, umesto sistemskog padajućeg menija.'],
  },
  {
    version: '1.0.4',
    date: '2026-11-29',
    title: 'Sitnice u pretrazi',
    changes: [
      '🔎 Pretraga modela: kod izbora modela možeš da kucaš deo imena (npr. „giu“ za Giulia i Giulietta).',
      '🔕 Obaveštenje o novim oglasima na celom sajtu se prikazuje samo kad nemaš filtere.',
      '📝 Jasnija poruka kad pretraga nema rezultata.',
    ],
  },
  {
    version: '1.0.3',
    date: '2026-11-29',
    title: 'Nežnije prema sajtu',
    changes: [
      '🐢 Kolektor šalje upola manje zahteva: novi oglasi se proveravaju na 10 minuta, ceo sajt svake druge noći, sporijim tempom.',
      '🔔 Alarmi za omiljene i sačuvane pretrage i dalje proveravaju cene i uklanjanje svakog sata.',
    ],
  },
  {
    version: '1.0.2',
    date: '2026-11-29',
    title: 'Manje kopija baze',
    changes: ['💾 Server se već bekapuje, pa aplikacija više ne pravi dnevne kopije baze (štedi prostor).'],
  },
  {
    version: '1.0.1',
    date: '2026-11-29',
    title: 'Prijava preko Google-a',
    changes: ['🔑 Prijava preko Google-a je uključena, a dugme je sad latinicom.'],
  },
  {
    version: '1.0.0',
    date: '2026-11-28',
    title: 'Polovniji od polovnih',
    changes: [
      '🚗 Svi automobili sa polovniautomobili.com u našoj bazi, osveženi svakih par minuta.',
      '🔎 Poštena pretraga: tvoji filteri i tvoje sortiranje, bez plaćenih oglasa na vrhu. „Najnoviji“ znači stvarno objavljen poslednji.',
      '📉 Istorija cena za svaki auto, pojeftinjenja, i autići koji su obrisani pa ponovo oglašeni, spojeni u jedan.',
      '🔔 Neograničeni alarmi: mejl čim se pojavi auto koji tražiš (ili pojeftini), sa linkom baš na taj oglas.',
      '📊 Tržište: cena prema godištu i kilometraži, koliko se brzo prodaje, trend cena i najveća pojeftinjenja.',
      '⭐ Omiljeni, beleške, sakrivanje, poređenje do 4 auta i slanje oglasa drugarima.',
    ],
  },
];

export const LATEST: Release = CHANGELOG[0]!;

export function releasesSince(seen: string | null): Release[] {
  if (!seen) return [];
  return CHANGELOG.filter((r) => compareVersions(r.version, seen) > 0);
}
