# IRONLOG als Android-App

Eine selbst gebaute Android-App mit **WebView** kann von sich aus weder Dateien herunterladen noch das
Teilen-Menü öffnen, und die Kamera bekommt die Seite nur, wenn die App sie ausdrücklich freigibt.
Deshalb funktionieren dort Backup-Export und Barcode-Scanner nicht. Es gibt zwei Wege:

## Weg A (empfohlen): App neu als „Trusted Web Activity“ erzeugen

Statt einer WebView läuft IRONLOG dann im echten Chrome – Downloads, Teilen, Kamera und Updates
funktionieren wie im Browser, ohne eigenen Android-Code.

1. https://www.pwabuilder.com öffnen, `https://ethgg.github.io/IRONLOG2/` eingeben.
2. „Package for stores“ → **Android** → „Generate“ → ZIP herunterladen.
3. Die enthaltene `.apk`/`.aab` installieren (oder das Projekt in Android Studio öffnen und bauen).
4. Damit die Adressleiste verschwindet, muss Android die Datei `assetlinks.json` finden – und zwar an der
   **Wurzel der Domain**: `https://ethgg.github.io/.well-known/assetlinks.json`.
   Im Repo `IRONLOG2` abgelegt läge sie unter `…/IRONLOG2/.well-known/…` und würde **nicht** gefunden.
   Sie gehört deshalb in ein eigenes Repo mit dem Namen `ethgg.github.io` (die „Benutzerseite“ von GitHub Pages):
   - Repo `ETHGG/ethgg.github.io` anlegen, Pages aktivieren.
   - Datei `.well-known/assetlinks.json` (aus dem PWABuilder-ZIP) hineinlegen.
   - Eine leere Datei `.nojekyll` in die Wurzel legen – sonst blendet GitHub Pages Ordner mit Punkt aus.
   - Prüfen: Die Adresse oben im Browser öffnen, es muss der JSON-Inhalt erscheinen.

## Weg B: bestehende WebView-App erweitern

1. `IronlogWebView.kt` aus diesem Ordner nach `app/src/main/java/<dein/paket>/` kopieren und die
   `package`-Zeile oben anpassen – oder den Inhalt in deine vorhandene `MainActivity` übernehmen.
2. In `app/src/main/AndroidManifest.xml`:

   ```xml
   <uses-permission android:name="android.permission.INTERNET" />
   <uses-permission android:name="android.permission.CAMERA" />
   <uses-permission android:name="android.permission.VIBRATE" />
   <uses-feature android:name="android.hardware.camera" android:required="false" />

   <application …>
       <activity
           android:name=".IronlogWebView"
           android:exported="true"
           android:windowSoftInputMode="adjustResize"
           android:configChanges="orientation|screenSize|screenLayout|smallestScreenSize|keyboardHidden|uiMode|density">
           <intent-filter>
               <action android:name="android.intent.action.MAIN" />
               <category android:name="android.intent.category.LAUNCHER" />
           </intent-filter>
       </activity>
   </application>
   ```

   - `VIBRATE`: ohne diese Zeile bleibt das kurze Vibrieren beim Antippen und Abhaken von Sätzen aus.
   - `configChanges`: Drehen, Falten (Fold/Flip), geteilter Bildschirm und Hell/Dunkel-Wechsel starten die App
     sonst neu – ein laufendes Training bliebe zwar gespeichert, offene Eingaben gingen aber verloren.

3. In `app/build.gradle(.kts)` unter `dependencies` (falls noch nicht vorhanden):

   ```kotlin
   implementation("androidx.appcompat:appcompat:1.7.0")
   implementation("androidx.activity:activity-ktx:1.9.3")
   implementation("androidx.core:core-ktx:1.13.1")
   ```

4. Neu bauen und installieren.

Was dann geht:

| Funktion | Wie |
|---|---|
| Backup speichern | IRONLOG zeigt „Als Datei speichern“ → Android-Dialog „Speichern unter“ (Downloads, Google Drive …). Erfolg wird erst nach dem Schreiben gemeldet; schlägt das Schreiben fehl, bleibt keine leere Datei zurück. |
| Barcode-Scanner | Beim ersten Scan fragt Android nach der Kamera-Berechtigung. Die Kamera bekommt nur IRONLOG selbst. |
| Backup laden / Samsung-Health-Import | Dateiauswahl des Systems; mehrere Dateien dort, wo IRONLOG es erlaubt. |
| Zurück-Taste / -Geste | Schließt erst das offene Fenster in der App, dann die App – auch ab Android 16. |
| Randlos (ab Android 15 Pflicht) | Inhalt bleibt neben Statusleiste, 3-Tasten-Navigation und Tastatur sichtbar. |
| Fremde Links | Öffnen im Browser, nicht in der App. |

Die Brücke heißt `window.IronlogNative` mit `saveFile(dateiname, mime, inhalt)`; die App meldet über
`window.__ironlogNativeSaved(ok, info)` zurück. Ohne Brücke zeigt IRONLOG in der App einen Hinweis und
bietet „Als Text kopieren“ an. Kommt innerhalb von 8 Sekunden bei sichtbarer App keine Rückmeldung,
meldet IRONLOG das als Fehler, statt endlos zu warten.

> **Stand:** `IronlogWebView.kt` wurde ohne Android Studio geschrieben und bisher weder kompiliert noch auf
> einem Gerät getestet. Beim ersten Bauen bitte Fehlermeldungen an Claude weitergeben.
