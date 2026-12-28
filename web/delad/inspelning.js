// Mikrofonen, delad av idélådan och driftjournalen.
//
// Hooken sköter bara inspelningen: den lämnar tillbaka ljudet och håller
// reda på hur länge det spelats. Vad ljudet blir avgör sidan.
//
// Två former, med flit. `blob` är ljudet som ljud och är det nya klienter
// ska skicka – rakt in i servern och vidare till Whisper. `ljud` är samma
// sak base64-kodat till en data-URL: en tredjedel större och en kodning i
// vägen, men det är vad idélådan och driftjournalen ännu tar emot.
import { useEffect, useRef, useState } from 'react';

export function useInspelning() {
  const [spelar, sattSpelar] = useState(false);
  const [ljud, sattLjud] = useState(null);
  const [blob, sattBlob] = useState(null);
  const [sekunder, sattSekunder] = useState(0);
  const [fel, sattFel] = useState(null);
  const inspelare = useRef(null);
  const bitar = useRef([]);
  const klocka = useRef(null);
  // Den som väntar på att stoppa() ska bli klar. MediaRecorder avslutar
  // via onstop och FileReader via onload, så ljudet finns inte förrän
  // två händelser har passerat — och den som vill skicka iväg det
  // direkt efter stoppet måste kunna invänta dem.
  const vantande = useRef(null);

  // Mikrofonen måste släppas även om sidan byts mitt i en inspelning.
  useEffect(
    () => () => {
      clearInterval(klocka.current);
      if (inspelare.current?.state === 'recording') inspelare.current.stop();
    },
    []
  );

  const starta = async () => {
    sattFel(null);
    try {
      const strom = await navigator.mediaDevices.getUserMedia({ audio: true });
      const spelare = new MediaRecorder(strom);
      bitar.current = [];
      spelare.ondataavailable = (e) => e.data.size && bitar.current.push(e.data);
      spelare.onstop = () => {
        const inspelat = new Blob(bitar.current, { type: spelare.mimeType || 'audio/webm' });
        sattBlob(inspelat);
        const lasare = new FileReader();
        lasare.onload = () => {
          sattLjud(lasare.result);
          vantande.current?.(lasare.result);
          vantande.current = null;
        };
        lasare.readAsDataURL(inspelat);
        for (const spar of strom.getTracks()) spar.stop();
      };
      spelare.start();
      inspelare.current = spelare;
      sattSpelar(true);
      sattSekunder(0);
      klocka.current = setInterval(() => sattSekunder((s) => s + 1), 1000);
    } catch (e) {
      sattFel(`Mikrofonen gick inte att starta: ${e.message}`);
    }
  };

  /**
   * Stoppar, och ger ljudet som data-URL när det är färdigt.
   *
   * Returvärdet är frivilligt: den som bara vill stoppa struntar i det
   * och läser `ljud` ur tillståndet som förut.
   */
  const stoppa = () =>
    new Promise((klar) => {
      const spelare = inspelare.current;
      clearInterval(klocka.current);
      sattSpelar(false);
      if (spelare?.state !== 'recording') {
        klar(null);
        return;
      }
      vantande.current = klar;
      spelare.stop();
    });

  const nollstall = () => {
    sattLjud(null);
    sattBlob(null);
    sattSekunder(0);
    sattFel(null);
  };

  return { spelar, ljud, blob, sekunder, fel, starta, stoppa, nollstall, finns: !!navigator.mediaDevices };
}

export const klockslag = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
