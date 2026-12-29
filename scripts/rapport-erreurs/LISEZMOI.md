# Mail quotidien des erreurs de Ba9alino

Chaque jour à 18 h 15 (heure du Maroc), le serveur envoie un mail qui regroupe les erreurs des dernières 24 h.
Il part aussi quand il n'y a aucune erreur : si aucun mail n'arrive, c'est le serveur ou l'envoi qu'il faut regarder.

- **Lu :** journaux de `ba9alino-auth`, `ba9alino-storage` et `postgrest`, réponses 5xx de nginx et demandes refusées par la base (400). Les erreurs qui restent dans l'écran d'un vendeur, sans demande au serveur, ne sont pas vues.
- **À part du site :** un petit programme lancé par systemd. S'il échoue, le site n'en sait rien.
- **Rien de personnel :** ni nom, ni numéro, ni message, ni jeton. Le mail ne reprend que des textes écrits dans le code,
  des messages techniques connus, des adresses d'API et des nombres (`rapport_erreurs.py`, « Ce qui a le droit de sortir »).
- **Envoi raté :** trois essais, puis le mail du lendemain remonte jusqu'à 3 jours.

## Mettre en ligne

Sur le serveur, en root, une fois le code à jour :

```bash
bash /root/ba9alino/scripts/rapport-erreurs/installer.sh
nano /etc/ba9alino/alertes.json
systemctl start rapport-erreurs-ba9alino
```

1. `installer.sh` met le programme en place et affiche le mail du jour sans l'envoyer.
2. Dans `/etc/ba9alino/alertes.json`, remplir `email_vers` (qui reçoit), `smtp_utilisateur` (l'adresse Gmail qui envoie) et
   `smtp_mot_de_passe` : un « mot de passe d'application » créé dans le compte Google (validation en deux étapes activée),
   pas le mot de passe du compte. Ce fichier reste sur le serveur, jamais dans le dépôt.
3. La dernière ligne envoie un premier mail. Résultat : `journalctl -u rapport-erreurs-ba9alino -n 20`

Après une modification de ce dossier, relancer `installer.sh`. Tout retirer : `installer.sh arreter`.

Essais, sans aucun envoi : `python3 test_rapport_erreurs.py`

`rapport_erreurs.py`, `installer.sh` et les essais sont identiques dans les dépôts de Moalim, etrack et Ba9alino ; seul
`projet.ini` change.
