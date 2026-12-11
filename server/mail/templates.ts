import { formatPrice, paListingUrl, percentChange, photoUrl, plural, specLine } from '../../shared/format';
import { DAY, localParts } from '../../shared/time';
import type { NotificationKind } from '../../shared/types';

export interface MailItem {
  kind: NotificationKind;
  listing: {
    id: number;
    title: string;
    price: number | null;
    currency: string;
    year: number | null;
    mileage: number | null;
    fuel: string | null;
    powerHp: number | null;
    city: string | null;
    image: string | null;
    vehicleSince: number | null;
  } | null;
  searchName: string | null;
  oldValue: number | null;
  newValue: number | null;
  fromName: string | null;
  note: string | null;
}

export interface Mail {
  subject: string;
  html: string;
  text: string;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function headline(item: MailItem, now: number): string {
  const l = item.listing;
  const price = (n: number | null) => formatPrice(n, l?.currency);
  switch (item.kind) {
    case 'new':
      return '🆕 Novi oglas';
    case 'repost': {
      const days = l?.vehicleSince ? Math.max(1, Math.round((now - l.vehicleSince) / DAY)) : null;
      const was = item.oldValue !== null ? `, ranije ${price(item.oldValue)}` : '';
      return `🔁 Ponovo oglašen${days ? ` (prvi put viđen pre ${days} ${plural(days, 'dan', 'dana', 'dana')}${was})` : was ? ` (${was.slice(2)})` : ''}`;
    }
    case 'price':
      return `📉 Pojeftinio: ${price(item.oldValue)} → ${price(item.newValue)} (${percentChange(item.oldValue!, item.newValue!)}%)`;
    case 'fav_price': {
      const down = (item.newValue ?? 0) < (item.oldValue ?? 0);
      return `⭐ Omiljeni ${down ? 'pojeftinio' : 'poskupeo'}: ${price(item.oldValue)} → ${price(item.newValue)}`;
    }
    case 'fav_removed':
      return '⭐ Omiljeni je skinut sa sajta (verovatno prodat)';
    case 'fav_repost':
      return '⭐ Omiljeni je ponovo oglašen';
    case 'share_car':
      return `📨 ${item.fromName ?? 'Neko'} ti šalje oglas`;
    case 'share_search':
      return `📨 ${item.fromName ?? 'Neko'} ti šalje pretragu „${item.searchName ?? ''}“`;
  }
}

function subjectOf(items: MailItem[]): string {
  if (items.length === 1) {
    const it = items[0]!;
    const title = it.listing?.title ?? '';
    switch (it.kind) {
      case 'new':
        return `🚗 Novo: ${title} · ${formatPrice(it.listing!.price, it.listing!.currency)}`;
      case 'repost':
        return `🔁 Ponovo oglašen: ${title}`;
      case 'price':
        return `📉 Pojeftinio: ${title} (${formatPrice(it.oldValue)} → ${formatPrice(it.newValue)})`;
      case 'fav_price':
        return `⭐ Nova cena: ${title} (${formatPrice(it.oldValue)} → ${formatPrice(it.newValue)})`;
      case 'fav_removed':
        return `⭐ Skinut sa sajta: ${title}`;
      case 'fav_repost':
        return `⭐ Ponovo oglašen: ${title}`;
      case 'share_car':
        return `📨 ${it.fromName ?? 'Neko'} ti šalje: ${title}`;
      case 'share_search':
        return `📨 ${it.fromName ?? 'Neko'} ti šalje pretragu „${it.searchName ?? ''}“`;
    }
  }
  const n = (kinds: NotificationKind[]) => items.filter((i) => kinds.includes(i.kind)).length;
  const parts: string[] = [];
  const fresh = n(['new', 'repost']);
  const drops = n(['price']);
  const favs = n(['fav_price', 'fav_removed', 'fav_repost']);
  const shared = n(['share_car', 'share_search']);
  if (fresh) parts.push(`${fresh} ${plural(fresh, 'nov oglas', 'nova oglasa', 'novih oglasa')}`);
  if (drops) parts.push(`${drops} ${plural(drops, 'pojeftinjenje', 'pojeftinjenja', 'pojeftinjenja')}`);
  if (favs) parts.push(`${favs} ${plural(favs, 'vest', 'vesti', 'vesti')} o omiljenima`);
  if (shared) parts.push(`${shared} ${plural(shared, 'poruka', 'poruke', 'poruka')}`);
  return `🚗 ${parts.join(' · ')}`;
}

/** One combined email with everything a person hasn't been emailed yet. */
export function alertMail(
  name: string,
  items: MailItem[],
  opts: { publicUrl: string; unsubscribeUrl: string; now: number },
): Mail {
  const { publicUrl, now } = opts;
  const blocks: string[] = [];
  const lines: string[] = [`Zdravo ${name},`, ''];
  for (const item of items) {
    const l = item.listing;
    const head = headline(item, now);
    const search = item.searchName && item.kind !== 'share_search' ? `Pretraga: ${item.searchName}` : null;
    const note = item.note ? `„${item.note}“` : null;
    if (!l) {
      const link = `${publicUrl}/alarmi`;
      blocks.push(`<tr><td style="padding:14px 0;border-bottom:1px solid #e6e8f0">
        <div style="font-weight:700;color:#1b2140">${esc(head)}</div>
        ${note ? `<div style="color:#4a5170;margin-top:4px">${esc(note)}</div>` : ''}
        <a href="${esc(link)}" style="display:inline-block;margin-top:8px;color:#2f4fd8;font-weight:600">Otvori u aplikaciji →</a></td></tr>`);
      lines.push(head, ...(note ? [note] : []), link, '');
      continue;
    }
    const app = `${publicUrl}/oglas/${l.id}`;
    const pa = paListingUrl(l.id, l.title);
    const spec = specLine(l);
    const img = l.image
      ? `<a href="${esc(app)}"><img src="${esc(photoUrl(l.image, '370x278'))}" width="148" height="111" alt="" style="border-radius:10px;display:block;object-fit:cover"></a>`
      : '';
    blocks.push(`<tr><td style="padding:14px 0;border-bottom:1px solid #e6e8f0">
      <table role="presentation" cellpadding="0" cellspacing="0"><tr>
      ${img ? `<td valign="top" style="padding-right:14px">${img}</td>` : ''}
      <td valign="top">
        <div style="font-size:13px;font-weight:700;color:#2f4fd8">${esc(head)}</div>
        <div style="font-size:16px;font-weight:700;color:#1b2140;margin-top:2px">${esc(l.title)}</div>
        <div style="font-size:18px;font-weight:800;color:#1b2140;margin-top:2px">${esc(formatPrice(l.price, l.currency))}</div>
        <div style="font-size:13px;color:#4a5170;margin-top:2px">${esc(spec)}</div>
        ${note ? `<div style="font-size:13px;color:#4a5170;margin-top:4px">${esc(note)}</div>` : ''}
        ${search ? `<div style="font-size:12px;color:#6b7290;margin-top:4px">${esc(search)}</div>` : ''}
        <div style="margin-top:8px;font-size:14px"><a href="${esc(app)}" style="color:#2f4fd8;font-weight:600">U aplikaciji</a>
        &nbsp;·&nbsp;<a href="${esc(pa)}" style="color:#2f4fd8;font-weight:600">Na polovniautomobili.com</a></div>
      </td></tr></table></td></tr>`);
    lines.push(head, l.title, formatPrice(l.price, l.currency), spec, ...(note ? [note] : []), ...(search ? [search] : []), `U aplikaciji: ${app}`, `Na PA: ${pa}`, '');
  }
  const footer = `Ovaj mejl stiže jer imaš alarme u PolovnijiAutomobili. Podešavanja: ${publicUrl}/alarmi`;
  lines.push('—', footer, `Pauziraj sva obaveštenja: ${opts.unsubscribeUrl}`);
  const html = `<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f3f4f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f9;padding:16px 8px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;padding:20px">
<tr><td style="font-size:20px;font-weight:800;color:#1b2140">🚗 PolovnijiAutomobili</td></tr>
<tr><td style="font-size:14px;color:#4a5170;padding-top:4px">Zdravo ${esc(name)}, evo šta je novo.</td></tr>
${blocks.join('\n')}
<tr><td style="font-size:12px;color:#6b7290;padding-top:16px">Ovaj mejl stiže jer imaš alarme u PolovnijiAutomobili.
<a href="${esc(publicUrl)}/alarmi" style="color:#6b7290">Podešavanja</a> · <a href="${esc(opts.unsubscribeUrl)}" style="color:#6b7290">Pauziraj sva obaveštenja</a></td></tr>
</table></td></tr></table></body></html>`;
  return { subject: subjectOf(items), html, text: lines.join('\n') };
}

/** An invitation to the app, sent to the invited address right when the admin creates it. */
export function inviteMail(opts: { inviter: string; email: string; url: string; expiresAt: number; publicUrl: string }): Mail {
  const { inviter, email, url, expiresAt, publicUrl } = opts;
  const e = localParts(expiresAt);
  const until = `${e.d}. ${e.m}. ${e.y}. u ${String(e.h).padStart(2, '0')}:${String(e.mi).padStart(2, '0')}`;
  const perks = [
    ['🔎', 'Poštena pretraga', 'Svi oglasi sa polovniautomobili.com, bez plaćenih na vrhu. „Najnoviji“ su stvarno najnoviji.'],
    ['📉', 'Istorija cena', 'Svaka promena cene, i automobili koji su obrisani pa ponovo oglašeni, na jednom mestu.'],
    ['🔔', 'Alarmi koji stižu na vreme', 'Sačuvaj pretragu i dobij mejl par minuta nakon što se pojavi automobil za tebe.'],
  ];
  const subject = `🚗 ${inviter} te poziva u PolovnijiAutomobili`;
  const text = [
    'Zdravo,',
    '',
    `${inviter} te poziva u PolovnijiAutomobili, privatnu aplikaciju za praćenje polovnih automobila sa polovniautomobili.com.`,
    '',
    ...perks.map(([, title, body]) => `• ${title}: ${body}`),
    '',
    `Prihvati pozivnicu: ${url}`,
    '',
    `Prijavi se Google nalogom ${email}. Link važi do ${until} i može da se iskoristi jednom.`,
    '',
    '—',
    `Ako ne znaš o čemu se radi, slobodno ignoriši ovaj mejl. ${publicUrl}`,
  ].join('\n');
  const html = `<!doctype html><html lang="sr-Latn"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#f3f4f9;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f9;padding:16px 8px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;padding:24px">
<tr><td align="center" style="font-size:44px;line-height:1">🚗</td></tr>
<tr><td align="center" style="font-size:22px;font-weight:800;color:#1b2140;padding-top:10px">Polovniji<span style="color:#2f4fd8">Automobili</span></td></tr>
<tr><td align="center" style="font-size:16px;color:#1b2140;padding-top:16px"><b>${esc(inviter)}</b> te poziva u aplikaciju&nbsp;🎉</td></tr>
<tr><td align="center" style="font-size:14px;color:#4a5170;padding-top:6px">Privatna aplikacija za praćenje polovnih automobila sa polovniautomobili.com.</td></tr>
<tr><td style="padding-top:18px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">
${perks
  .map(
    ([icon, title, body]) => `<tr><td valign="top" style="font-size:20px;padding:8px 12px 8px 0;width:28px">${icon}</td>
<td style="padding:8px 0"><div style="font-size:15px;font-weight:700;color:#1b2140">${esc(title!)}</div><div style="font-size:14px;color:#4a5170;margin-top:2px">${esc(body!)}</div></td></tr>`,
  )
  .join('\n')}
</table></td></tr>
<tr><td align="center" style="padding-top:22px">
<a href="${esc(url)}" style="display:inline-block;background:#2f4fd8;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;padding:14px 28px;border-radius:999px">Prihvati pozivnicu</a></td></tr>
<tr><td align="center" style="font-size:13px;color:#4a5170;padding-top:14px">Prijavi se Google nalogom <b>${esc(email)}</b>.<br>Link važi do ${esc(until)} i može da se iskoristi jednom.</td></tr>
<tr><td align="center" style="font-size:12px;color:#6b7290;padding-top:14px">Dugme ne radi? Otvori ovaj link:<br><a href="${esc(url)}" style="color:#2f4fd8;word-break:break-all">${esc(url)}</a></td></tr>
<tr><td align="center" style="padding-top:20px"><div style="font-size:12px;color:#6b7290;border-top:1px solid #e6e8f0;padding-top:14px">Ako ne znaš o čemu se radi, slobodno ignoriši ovaj mejl.</div></td></tr>
</table></td></tr></table></body></html>`;
  return { subject, html, text };
}

/** Plain admin notice (collector blocked or back). */
export function adminMail(subject: string, body: string, publicUrl: string): Mail {
  const text = `${body}\n\n${publicUrl}/admin`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1b2140">
<p style="white-space:pre-wrap">${esc(body)}</p><p><a href="${esc(publicUrl)}/admin">Otvori admin stranu</a></p></body></html>`;
  return { subject, html, text };
}

/** A comment or idea someone sent from their profile, to the admins. */
export function feedbackMail(opts: { name: string; email: string; text: string; version: string; at: number }): Mail {
  const { name, email, text, version, at } = opts;
  const t = localParts(at);
  const when = `${t.d}. ${t.m}. ${t.y}. u ${String(t.h).padStart(2, '0')}:${String(t.mi).padStart(2, '0')}`;
  const firstLine = text.split('\n')[0]!;
  const subject = `💬 ${name}: ${firstLine.length > 60 ? `${firstLine.slice(0, 59)}…` : firstLine}`;
  const meta = `${name} <${email}> · ${when} · v${version}`;
  const plain = `${text}\n\n—\n${meta}\nOdgovor na ovaj mejl stiže direktno pošiljaocu.`;
  const html = `<!doctype html><html><body style="font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1b2140">
<p style="white-space:pre-wrap;font-size:15px">${esc(text)}</p>
<p style="font-size:12px;color:#6b7290;border-top:1px solid #e6e8f0;padding-top:10px">${esc(meta)}<br>Odgovor na ovaj mejl stiže direktno pošiljaocu.</p></body></html>`;
  return { subject, html, text: plain };
}
