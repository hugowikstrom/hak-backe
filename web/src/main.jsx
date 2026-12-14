import { createRoot } from 'react-dom/client';
import { App } from './app.jsx';
import './stil.css';

/**
 * En telefon som öppnar hak.nattviken.com ska hamna i appen, inte på sidan.
 *
 * Backsystemet är byggt för en skärm man sitter framför: bred meny,
 * tabeller, flera kolumner. På en telefon blir det en hemsida man nyper
 * och drar i. Mobilappen under /mobil/ är samma system fast gjort för
 * handen – stora tryckytor, en sak i taget, och den går att lägga på
 * hemskärmen.
 *
 * Tre spärrar, så att omdirigeringen aldrig blir i vägen:
 *
 *   BARA ROTEN. En länk till /ekonomi eller /jour ska visa det den pekar
 *   på. Mobilappen har inte alla sidor, och att kasta någon till
 *   startskärmen för att hen följde en länk vore sämre än en bred tabell.
 *
 *   BARA TELEFONER. Grov pekdon och smal skärm. En laptop med smalt
 *   fönster flyttas inte.
 *
 *   DEN SOM VALT FÅR BEHÅLLA SITT VAL. ?stor=1 stänger av den, och valet
 *   kommer ihåg sig. Vägen tillbaka till appen står i mobilappens
 *   kontovy och på /mina.
 *
 * Körs före React monterar: annars hinner sidan ritas och blinka bort.
 */
const telefon = () =>
  window.matchMedia?.('(max-width: 820px) and (pointer: coarse)').matches ?? false;

try {
  const param = new URLSearchParams(location.search);
  if (param.has('stor')) localStorage.setItem('hak-stor-skarm', '1');
  if (param.has('app')) localStorage.removeItem('hak-stor-skarm');

  const valtStor = localStorage.getItem('hak-stor-skarm') === '1';
  if (location.pathname === '/' && telefon() && !valtStor) {
    location.replace(`/mobil/${location.hash || ''}`);
  }
} catch {
  // Blockerade kakor eller privat läge: då står backsystemet kvar. Det
  // är sämre på en telefon, men det är inte trasigt.
}

createRoot(document.getElementById('rot')).render(<App />);
