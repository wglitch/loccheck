# Loccheck

**[Öppna Loccheck](https://wglitch.github.io/loccheck/)**

Statisk webbapp för att granska frekvenser över tid i en inspelning. Dra in en lokal video- eller ljudfil, välj en fil via **Välj video** eller **Välj ljudfil**, eller kör den syntetiska demon. Ljudfilväljaren har inget formatfilter, så WAV-filer kan väljas även om filväljaren saknar rätt typinformation. Filer bearbetas i webbläsaren.

## Kör lokalt

```sh
python3 -m http.server 3000 --directory docs
```

Öppna http://localhost:3000. Python används här bara som filserver. Appen kräver inga paket eller byggsteg.

## GitHub Pages

Lägg projektet i ett GitHub-repo som heter `loccheck`. Välj **Settings → Pages → Deploy from a branch** och välj `main` med katalogen `/docs`. Alla resurser laddas med relativa sökvägar och fungerar under `/loccheck/`.

## Analys

**Spektrogram live** använder mikrofonen och visar frekvensnivåerna bredvid ett rullande spektrogram. **Frys vyn** stannar bilden för granskning. En pågående inspelning fortsätter. Under **Sparade inspelningar** kan du spela upp, hämta ljudfilen eller öppna den i Locchecks analys. Inspelningarna lagras i IndexedDB i webbläsaren som spelade in dem. Mikrofonen kräver behörighet och en sida öppnad via HTTPS eller localhost.

Klicka i spektrogrammet för att söka i inspelningen. Växla mellan tids- och frekvensdetalj, nivå och lokal kontrast samt olika frekvensband. Vid tidszoom används reglaget Förskjutning för att flytta det synliga intervallet.

Analysen använder första ljudkanalen, resamplad till 8 192 Hz. Avkodning beror på webbläsarens formatstöd. Om direkt avkodning av en MOV- eller MP4-fil misslyckas försöker appen läsa ljudet separat från videospåret. FFmpeg 0.12.10 (WebAssembly) används när webbläsaren avvisar ljudet och direkt för filer större än 64 MiB. För stora filer läser FFmpeg källan i delar, vilket minskar minnesbehovet. Avkodaren hämtas från jsDelivr vid behov (cirka 31 MB) och körs i en worker. Inspelningen stannar i webbläsaren. Ljudet avkodas i minnet och spektrogrammet begränsas till 1 200 tidspunkter, så kortare klipp ger tätare tidsprov och fungerar bättre på telefoner.

Demon innehåller en simulerad Dopplerton, nätbrum och en abrupt ändring i bakgrundsbruset. Appen visualiserar mätningen för manuell granskning.

## Jämför tonspår

Välj **Markera vid spelmarkören** och tryck i spektrogrammet för att låsa den vita linjen vid en tid. Tryck sedan på höjden där stråket korsar linjen. Upprepa för minst två punkter i tidsordning och välj **Spara spår**. Med tangentbordet väljer du tid med vänster och höger pil och låser med Enter. Välj sedan frekvens med upp- och nedpil och tryck Enter för att lägga till punkten. **Nytt tonspår** låter dig också sätta tid och frekvens med ett tryck per punkt.

Öppna **Stor vy** för en större arbetsyta. **Nivå och lokal kontrast** visar två spektrogram med gemensam zoom, spelmarkör och tonspår. Tidszoomen går upp till 32× och centreras kring spelmarkören när den syns. Lägg till fler punkter längs böjen för att beskriva formen. Mellan markeringarna interpoleras frekvensen linjärt.

Sparade tonspår återställs när du öppnar samma fil igen i samma webbläsare. Under **Jämför tonspår** kan du också exportera profilerna till JSON och läsa in dem med originalklippet öppet. Profilfilen innehåller klippets namn och längd samt punkternas tider och frekvenser.

Under **Egna flygspår** fyller **Sparat tonspår** i ljudintervall och frekvensband för den valda profilen. Byt ADS‑B-fil för att pröva samma markering mot en annan flygbana. De turkosa punkterna visar profilen i originalet och efter Dopplerkorrigering. Platssökningen poängsätter fortfarande kontrasten i ljudet inom det valda bandet.

Loccheck grupperar de markerade spåren utifrån relativ frekvens över gemensam tid. Spåren skalas till 100 % vid början av den gemensamma tiden och flyttas inte i sidled. Toleransen begränsar den största parvisa RMS-skillnaden på logaritmisk frekvensskala i gruppen. Diagrammet visar varje kurva, medelvärdet och ±1 standardavvikelse. Spridningen beskriver de markerade spåren och är inget mått på sannolikheten för en gemensam källa.

## Hitta gemensamma tonspår

Visa 5–90 sekunder av inspelningen och välj önskat frekvensband. **Hitta gemensamma tonspår** provar olika tonhöjder längs nedåtböjda mallar i den synliga vyn och rankar grupper med minst två toner. Mallar ger först frekvenskandidater. Sökningen mäter sedan korta block av FFT-värden runt lokala toppar och jämför de centrerade, normaliserade frekvensprofilerna vid samma tider. Minst två toner måste få stöd i samma block, och en grupp måste ha stöd i flera block. Sökningen visar den högst rankade gruppen och bästa poäng från samma sökning med kurvans frekvensföljd omvänd. Poängen är ett jämförelsemått, inte en kalibrerad sannolikhet.

**Läs in flygkurva** tar en JSON-fil med `{"points":[{"time":0,"factor":1.2},{"time":30,"factor":0.8}]}`. Tiderna anges i sekunder relativt antagen inspelningsstart och inkluderar ljudets gångtid. Faktoren är förhållandet mellan mottagen och utsänd frekvens. Sökningen provar ett gemensamt tidsskift från −60 till +10 sekunder i steg om två sekunder, för både flygkurvan och den omvända kontrollen. Grafen visar de uppmätta topparna i block med gemensamt stöd och lämnar luckor där mätningen saknas. Manuellt markerade spår kan fortfarande jämföras separat i den normaliserade grafen.

## Automatisk helklippsanalys

När ljudet är avkodat startar Loccheck en helklippssökning i bakgrunden. Den går igenom överlappande fönster på upp till 40 sekunder med två FFT-fönster: 0,5 sekunder upp till 1 000 Hz och 2 sekunder upp till 600 Hz. Den söker både efter toppar och efter dalar relativt närliggande frekvenser. Upp till 16 förslag visas, med överlappande träffar av samma typ sammanslagna till ett förslag. Välj ett förslag för att ställa in tid, frekvensband och zoom. Dalspår visas streckade.

Helklippsanalysen listar också **Enskilt tonspår**. Den länkar närliggande spektraltoppar mellan tidssteg, med hänsyn till föregående lutning, och kan följa spår som stiger, faller eller vänder. Korta luckor får vara kvar i grafen. Stationärt brum och mycket korta spår sorteras bort. Ett enskilt tonspår är en akustisk observation och identifierar ingen flygpassage.

Sökningen letar efter familjer av fallande kurvor och jämför med omvända mallar. Förslag där kontrollen får minst lika hög poäng märks med svagt stöd. Dalspår visar lokal dämpning och kan ha flera orsaker. Den riktade sökningen med en importerad flygkurva finns kvar i spektrogramvyn.

## Följ ett synligt stråk

Välj **Följ ett stråk** och tryck ungefär vid början och slutet på bandet i spektrogrammet. Appen letar efter en kontinuerlig följd av lokala frekvenstoppar runt linjen mellan punkterna. Den visar det längsta sammanhängande avsnittet med stöd i ljudet. **Spara stråket** lägger till mätningen i jämförelsen. För en tvär sväng kan du markera ett kortare avsnitt.

## Platssökning med egna flygspår

1. Öppna ljudet eller videon och fäll ut **Platssökning med flygspår → Egna flygspår**.
2. Ange områdets mittpunkt, kartbredd och den tidigaste möjliga inspelningsstarten. Välj enhetens tidszon eller UTC. Om du känner minuten kan du ange sekund 00 och ett startfönster på 59 sekunder. Vid längre startfönster växer steget mellan prövade starttider.
3. Välj en ADS‑B-fil för den första passagen. Ange var ljudspåret ligger i klippet och vilket frekvensband du ser. Vid övertoner anger du bandet kring grundtonen. Om du har en andra passage kan du ange dess ADS‑B-fil och ljudintervall separat.
4. Välj **Sök med importerade spår**. Klicka på en kartcell för originalets och den Dopplerkorrigerade tonkurvan. **Välj blå markören** låter dig granska den angivna mittpunkten. Knappen **Visa kartbakgrund** hämtar kartbilder från OpenStreetMap.

Importen tar readsb/ADSB.lol-spår med `timestamp` och `trace`, OpenSky-spår med `path`, och CSV. Öppna **Hitta och spara ett flygspår** för att gå till flygnumrets historik på Flightradar24. Kopiera registreringen från rätt datum. Sidan slår sedan upp flygplanets ICAO-adress och länkar till rätt dygn i ADSB.lols arkiv. Har du redan adressen kan du ange den direkt.

Exempel på CSV med två positioner och höjd i meter över havet:

```csv
timestamp,lat,lon,altitude_m
2026-07-18T10:43:00Z,58.2000,15.6000,1850
2026-07-18T10:43:05Z,58.2020,15.6100,1860
```

Tidsstämpeln i CSV kan också anges som Unixsekunder eller Unixmillisekunder. Använd kolumnen `altitude_ft` för höjd i fot. Spara hela flygpassagen med marginal före och efter ljudet för beräkning av ljudets gångtid. Luckor större än 35 sekunder delar flygspåret i separata avsnitt.

Vyn visar kartor för respektive passage och deras bästa gemensamma passning. Om spåren täcker ett senare tidsfönster körs också en kontroll där. Vid grundton och övertoner i det första spåret väljs passningen utifrån de två första tonerna. Den tredje mäts vid samma plats, tid och grundton. Med två passager kan du också välja **Spår 2 vid spår 1:s plats och tid**. Där prövas det andra spåret vid det första spårets bästa ruta och tid, med en fritt anpassad tonhöjd. Både inspelningen och de importerade spåren bearbetas i webbläsaren.
