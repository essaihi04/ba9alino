#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Le mail quotidien des erreurs du serveur (29/12/2026).

    rapport_erreurs.py            prépare le rapport et l'envoie
    rapport_erreurs.py --apercu   l'affiche, n'envoie rien et ne note rien

Le MÊME fichier sert à Moalim, etrack et Ba9alino : seul `projet.ini`, à côté, change. Une correction faite ici est à
recopier dans les deux autres dépôts.

- À part de l'application : il relit les journaux déjà écrits par le serveur. S'il échoue, le site n'en sait rien.
- Un seul mail par jour, erreurs regroupées et comptées. Il part aussi quand tout va bien : pas de mail = à regarder.
- Rien de personnel ne sort. Les journaux contiennent des noms, des numéros et des messages ; le mail, lui, n'est
  composé que de : textes présents mot pour mot dans le code du projet, messages techniques connus (MOTIFS), fichier et
  ligne, adresses de l'API réduites aux mots du code, nombres et heures. Le reste est remplacé par une phrase neutre.
- Les réglages du mail restent sur le serveur (JSON, voir alertes.json.exemple), jamais dans le code.

Python 3.6 ou plus, sans rien installer.
"""
import argparse
import bisect
import configparser
import glob
import gzip
import io
import json
import os
import re
import smtplib
import ssl
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

try:
    from zoneinfo import ZoneInfo
    MAROC = ZoneInfo("Africa/Casablanca")
except Exception:  # noqa: BLE001 - Python < 3.9 ou base des fuseaux absente
    MAROC = timezone.utc

ICI = os.path.dirname(os.path.abspath(__file__))
HEURES, HEURES_MAX = 24, 72        # après un envoi raté, le suivant remonte jusqu'à 3 jours
LIGNES_PAR_PARTIE = 10
ARRET, CODE, REPONSE, ECRAN, ALERTE, AUTRE = (
    "Arrêts du serveur", "Erreurs du code", "Demandes en échec", "Pannes vues à l'écran", "Alertes déjà notées",
    "Autres messages d'erreur")
PARTIES = (ARRET, CODE, REPONSE, ECRAN, ALERTE, AUTRE)

# ── Ce qui a le droit de sortir ────────────────────────────────────────────────────────────────────────────────────────
_ID = r"[A-Za-z_$][\w$.]{0,60}"
MOTIFS = [re.compile(m, re.A) for m in (
    # navigateur et Node
    r"Cannot read propert(?:y|ies) (?:'%s' )?of (?:undefined|null)(?: \(reading '%s'\))?" % (_ID, _ID),
    r"\b%s is not (?:a function|defined|iterable|a constructor)\b" % _ID,
    r"Failed to fetch dynamically imported module", r"Importing a module script failed", r"Failed to fetch",
    r"Loading (?:CSS )?chunk [\w-]{1,40} failed", r"Load failed", r"fetch failed", r"socket hang up",
    r"Maximum call stack size exceeded", r"Minified React error #\d{1,4}", r"heap out of memory",
    r"Unexpected token", r"Unexpected end of JSON input", r"\bE(?:CONNREFUSED|TIMEDOUT|CONNRESET|NOTFOUND|PIPE|NOSPC|NOMEM|ADDRINUSE|MFILE)\b",
    r"\bEAI_AGAIN\b", r"Cannot find (?:module|package)", r"Request failed with status code \d{3}",
    # base de données
    r'(?:relation|column|function|table) "?%s"? (?:of relation "%s" )?does not exist' % (_ID, _ID),
    r'null value in column "%s"(?: of relation "%s")? violates not-null constraint' % (_ID, _ID),
    r'duplicate key value violates unique constraint "%s"' % _ID,
    r'violates (?:foreign key|check|exclusion) constraint "%s"' % _ID,
    r'violates row-level security policy(?: for table "%s")?' % _ID,
    r"permission denied for (?:table|schema|function|relation|view|sequence) %s" % _ID,
    r"invalid input syntax for type [a-z ]{2,30}", r"invalid input value for enum %s" % _ID,
    r"Could not find the '%s' column of '%s' in the schema cache" % (_ID, _ID),
    r"canceling statement due to (?:statement timeout|lock timeout)", r"deadlock detected",
    r"too many (?:connections|clients already)", r"password authentication failed", r"\bPGRST\d{3}\b",
    # Python
    r"'%s' object (?:has no attribute '%s'|is not (?:subscriptable|callable|iterable))" % (_ID, _ID),
    r"name '%s' is not defined" % _ID, r"No module named '%s'" % _ID, r"cannot import name '%s'" % _ID,
    r"(?:list|tuple|string) index out of range", r"got an unexpected keyword argument '%s'" % _ID,
    r"missing \d+ required (?:positional|keyword-only) arguments?", r"No space left on device", r"Too many open files",
    r"Permission denied", r"Expecting value", r"Connection (?:refused|reset by peer|timed out|aborted)",
    # services appelés
    r"Insufficient Balance", r"insufficient_quota", r"rate.?limit", r"Too Many Requests", r"(?:[Rr]ead |[Cc]onnect )?[Tt]imed out",
)]
CLASSE = re.compile(r"\b((?:[A-Za-z_]\w*\.)*[A-Z]\w{1,50}(?:Error|Exception|Timeout|Interrupt|Exit))\b(?=:|\(|$|\s*$)", re.A)
ERREUR = re.compile(r"erreur|error|fail|échou|échec|exception|critical|fatal|panic|impossible|indisponible|\bpanne\b", re.I)


def message_technique(texte):
    """Le premier message technique connu, tel quel ; '' si le texte n'en contient pas (il peut alors être personnel)."""
    for motif in MOTIFS:
        m = motif.search(texte or "")
        if m:
            return m.group(0)
    return ""


class CodeDuProjet:
    """Les textes écrits dans le code : la seule référence pour savoir qu'un libellé n'est pas une donnée."""
    MESSAGE = re.compile(r"error|warn|print|log|raise|exception|alert|panne|signaler|noter", re.I)

    def __init__(self, dossiers):
        self.mots, libelles, self.lu = set(), set(), False
        for dossier in dossiers:
            for racine, sous, fichiers in os.walk(dossier):
                sous[:] = [s for s in sous if s not in ("node_modules", ".venv", "dist", "data", "uploads", "tests", ".git", "assets")]
                for nom in fichiers:
                    if not nom.endswith((".py", ".js", ".mjs", ".cjs", ".ts", ".tsx", ".jsx", ".sh")) or ".test." in nom:
                        continue
                    try:
                        with io.open(os.path.join(racine, nom), encoding="utf-8", errors="ignore") as f:
                            texte = f.read(2000000)
                    except OSError:
                        continue
                    self.lu = True
                    self.mots.update(re.findall(r"[A-Za-z][\w-]*", texte, re.A))
                    avant = ""
                    for ligne in texte.split("\n"):       # ce qui suit un guillemet, là où le code écrit un message
                        if self.MESSAGE.search(ligne) or self.MESSAGE.search(avant):
                            libelles.update(" ".join(x.split()) for x in re.findall(r"""(?=["'`]([\w\[«].{3,120}))""", ligne[:1000]))
                        avant = ligne
        self.libelles = sorted(libelles)

    def libelle(self, texte):
        """Le plus long début de `texte` écrit mot pour mot dans le code (« [chatbot] ajout de numéro: »), sinon ''."""
        mots = str(texte)[:400].split()[:14]
        while mots:
            debut = " ".join(mots)
            if len(mots) > 1 or debut[0] == "[" or len(debut) >= 10:       # un mot court seul pourrait être un prénom
                i = bisect.bisect_left(self.libelles, debut)
                for x in self.libelles[i:i + 40]:
                    if not x.startswith(debut):
                        break
                    if not re.match(r"\w", x[len(debut):len(debut) + 1]):      # pas un bout de mot
                        return debut.rstrip(" :;,(→-—=")
            mots.pop()
        return ""

    def route(self, adresse):
        """« /api/students/:id » : sans paramètres, et chaque morceau absent du code devient « :x »."""
        morceaux = [m for m in str(adresse).split("?")[0].split("#")[0].split("/") if m]
        sortie = []
        for m in morceaux[:7]:
            if re.match(r"^:\w{1,30}$", m, re.A) or (m[0].islower() and m in self.mots):
                sortie.append(m)
            elif re.match(r"^\d+$", m):
                sortie.append(":n")
            else:
                sortie.append(":x")
        return "/" + "/".join(sortie) + ("/…" if len(morceaux) > 7 else "")


# ── Le regroupement ────────────────────────────────────────────────────────────────────────────────────────────────────
class Rapport:
    def __init__(self, code, depuis, jusqua):
        self.code, self.depuis, self.jusqua = code, depuis, jusqua
        self.groupes, self.non_lus = {}, []

    def noter(self, partie, titre, quand, qui=None):
        if not self.depuis <= quand <= self.jusqua:
            return
        g = self.groupes.setdefault((partie, titre[:220]), {"fois": 0, "derniere": 0, "qui": set()})
        g["fois"] += 1
        g["derniere"] = max(g["derniere"], quand)
        if qui:
            g["qui"].add(qui)          # sert seulement à compter

    def total(self):
        return sum(g["fois"] for g in self.groupes.values())


class LecteurDeJournal:
    """Lit un journal texte ligne à ligne et reconnaît traces Python, traces Node et messages d'erreur."""
    PREFIXE = re.compile(r"^(?:\d{4}-\d\d-\d\d[ T]\d\d:\d\d:\d\d(?:[.,]\d+)?:? )?(?:(?:ERROR|WARNING|CRITICAL|INFO|DEBUG):?\s+)?")
    REQUETE = re.compile(r"^\[req \w+ ([A-Z]+) (\S+)[^\]]*\]\s*")
    MARQUE = re.compile(r"\[(HTTP5XX|HTTP-SLOW|CLIENT-ERR|UNHANDLED|FATAL)\] (\{.*\})\s*$")
    CADRE_PY = re.compile(r'^\s+File "([^"]+)", line (\d+)')
    CADRE_JS = re.compile(r"^\s+at .*?\(?((?:file://)?/[^\s():]+):(\d+):\d+\)?$")
    ENCHAINE = ("During handling of the above exception", "The above exception was the direct cause")

    def __init__(self, rapport, source, tout=False):
        self.r, self.source, self.tout = rapport, source, tout
        self.trace, self.cadre, self.attente = False, "", None

    def _ou(self, chemin, ligne):
        if re.search(r"site-packages|node_modules|/lib/python|\.venv|node:", chemin):
            return ""
        nom = "/".join(chemin.split("/")[-2:])
        return "%s ligne %s" % (nom, ligne) if re.match(r"^[\w./-]+$", nom, re.A) else ""

    def vider(self):
        """Note l'erreur en attente (on attendait la suite : lignes « at … », code de la base)."""
        a, self.attente = self.attente, None
        if a:
            titre = " · ".join(x for x in (a["libelle"], a["classe"], a["message"], a["code"], a["ou"], a["route"]) if x)
            self.r.noter(a["partie"], titre or "Message non détaillé, à lire sur le serveur (%s)" % self.source, a["quand"])

    def ligne(self, texte, quand):
        brut = texte.rstrip("\n")
        if self.trace:
            m = self.CADRE_PY.match(brut)
            if m:
                self.cadre = self._ou(m.group(1), m.group(2)) or self.cadre
                return
            if not brut.strip() or brut[0] in " \t":
                return
            self.trace = False
            self._attendre(CODE, brut, quand, ou=self.cadre)
            return
        if brut.startswith("Traceback (most recent call last)"):
            self.vider()
            self.trace, self.cadre = True, ""
            return
        if brut.startswith(self.ENCHAINE):
            self.attente = None                       # la même erreur, racontée une 2e fois par la trace suivante
            return
        if not brut.strip():
            return
        if brut[0] in " \t}]":                        # suite de l'erreur précédente
            self._completer(brut)
            return
        self.vider()
        propre = self.PREFIXE.sub("", brut, count=1)
        m = self.MARQUE.search(propre)
        if m:
            self._marquee(m.group(1), m.group(2), quand)
            return
        if propre.startswith("Exception in ASGI application"):
            return                                    # la trace arrive juste après
        route = ""
        m = self.REQUETE.match(propre)
        if m:
            route, propre = "%s %s" % (m.group(1), self.r.code.route(m.group(2))), propre[m.end():]
        if self.tout or ERREUR.search(propre[:300]):
            self._attendre(AUTRE, propre, quand, route=route)

    def _attendre(self, partie, texte, quand, ou="", route=""):
        classe = CLASSE.search(texte[:300])
        code = re.search(r"(?<=\[)\d[0-9A-Z]{4}(?=\])", texte)      # code d'erreur de la base
        self.attente = {"partie": partie, "quand": quand, "ou": ou, "route": route,
                        "libelle": "" if partie == CODE else self.r.code.libelle(texte),
                        "classe": classe.group(1).split(".")[-1] if classe else ("Erreur" if partie == CODE else ""),
                        "message": message_technique(texte), "code": code.group(0) if code else ""}

    def _completer(self, brut):
        if not self.attente:
            return
        m = self.CADRE_JS.match(brut)
        if m:
            if not self.attente["ou"]:
                self.attente["ou"] = self._ou(m.group(1), m.group(2))
            return
        m = re.match(r"^\s+code: '(\d[0-9A-Z]{4}|PGRST\d{3}|E[A-Z_]{3,20})'", brut)
        if m and not self.attente["code"]:
            self.attente["code"] = m.group(1)
        elif not self.attente["message"]:
            self.attente["message"] = message_technique(brut)

    def _marquee(self, marque, brut, quand):
        """Les lignes que le serveur d'etrack écrit déjà en JSON (backend/src/utils/errorTracking.js)."""
        try:
            j = json.loads(brut)
        except ValueError:
            return
        if marque == "HTTP-SLOW":
            return
        if marque == "HTTP5XX":
            cause = message_technique(j.get("error")) or self.r.code.libelle(j.get("error") or "")
            titre = "%s %s, réponse %s" % (re.sub(r"[^A-Z]", "", str(j.get("method")))[:7], self.r.code.route(j.get("route") or ""), entier(j.get("status")))
            self.r.noter(REPONSE, titre + (" · " + cause if cause else ""), quand, j.get("user"))
        elif marque == "CLIENT-ERR":
            self.r.noter(ECRAN, "%s · page %s" % (message_technique(j.get("message")) or "Erreur du navigateur non détaillée",
                                                  self.r.code.route(j.get("page") or "")), quand)
        else:
            classe = CLASSE.search(str(j.get("error") or ""))
            titre = " · ".join(x for x in (classe.group(1) if classe else "Erreur", message_technique(j.get("error"))) if x)
            self.r.noter(ARRET if marque == "FATAL" else CODE, titre, quand)


def entier(v):
    return v if isinstance(v, int) else "?"


# ── Les sources ────────────────────────────────────────────────────────────────────────────────────────────────────────
def etat_service(service):
    """(connu, état) : « active », « failed », « inactive »…"""
    p = subprocess.Popen(["systemctl", "show", "-p", "LoadState", "-p", "ActiveState", service], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    dit = dict(l.split("=", 1) for l in p.communicate()[0].decode("utf-8", "replace").split("\n") if "=" in l)
    return dit.get("LoadState") == "loaded", dit.get("ActiveState", "")


def lire_systemd(rapport, service):
    """Le journal d'un service systemd, une trace par processus (deux processus peuvent s'entremêler)."""
    connu, etat = etat_service(service)
    if not connu:
        raise OSError("service inconnu")              # sinon un nom faux donnerait « aucune erreur » pour toujours
    if etat in ("failed", "inactive"):
        rapport.noter(ARRET, "Le service %s est à l'arrêt en ce moment" % service, rapport.jusqua)
    p = subprocess.Popen(["journalctl", "-u", service, "--since", "@%d" % rapport.depuis, "-o", "json", "--no-pager", "-q"],
                         stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    lecteurs = {}
    for brut in p.stdout:
        try:
            j = json.loads(brut.decode("utf-8", "replace"))
        except ValueError:
            continue
        texte = j.get("MESSAGE")
        if isinstance(texte, list):                   # octets : journalctl rend une liste quand le texte n'est pas propre
            texte = bytes(bytearray(texte)).decode("utf-8", "replace")
        if not texte:
            continue
        quand = int(j.get("__REALTIME_TIMESTAMP", 0)) / 1e6
        if j.get("SYSLOG_IDENTIFIER") == "systemd":
            # « 15/TERM » : arrêt demandé (mise à jour, redémarrage), pas une panne
            if ("Main process exited" in texte and "15/TERM" not in texte) or "Failed to start" in texte:
                rapport.noter(ARRET, "Le service %s s'est arrêté tout seul" % service, quand)
            continue
        lecteur = lecteurs.setdefault(j.get("_PID"), LecteurDeJournal(rapport, service))
        for ligne in texte.split("\n"):
            lecteur.ligne(ligne, quand)
    for lecteur in lecteurs.values():
        lecteur.vider()
    if p.wait() != 0:
        raise OSError("journalctl a refusé")


def ouvrir(chemin):
    if chemin.endswith(".gz"):
        return io.TextIOWrapper(gzip.open(chemin, "rb"), encoding="utf-8", errors="replace")
    return io.open(chemin, encoding="utf-8", errors="replace")


def fichiers(rapport, motif):
    """Les fichiers du motif encore écrits pendant la période (journaux tournés compris)."""
    tous = glob.glob(os.path.expanduser(motif))
    if not tous:
        raise OSError("aucun fichier")
    return sorted(f for f in tous if os.path.getmtime(f) >= rapport.depuis)


def lire_pm2(rapport, motif):
    """Les journaux d'erreur pm2 : « 2026-12-29 11:20:22: texte », à l'heure du serveur."""
    date = re.compile(r"^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d): ?")
    for chemin in fichiers(rapport, motif):
        lecteur, quand = LecteurDeJournal(rapport, "pm2", tout=True), 0
        with ouvrir(chemin) as f:
            for ligne in f:
                m = date.match(ligne)
                if m:
                    quand = time.mktime(time.strptime(m.group(1) + " " + m.group(2), "%Y-%m-%d %H:%M:%S"))
                    ligne = ligne[m.end():]
                if quand >= rapport.depuis:
                    lecteur.ligne(ligne, quand)
        lecteur.vider()


def lire_nginx(rapport, motif, statuts):
    """Le journal d'accès nginx (format habituel). `statuts` : « 5xx » ou « 400:/rest/v1/ » (statut et début d'adresse)."""
    forme = re.compile(r'\[(\d\d/\w{3}/\d{4}:\d\d:\d\d:\d\d [+-]\d{4})\] "([A-Z]{3,7}) (\S+)[^"]*" (\d{3}) ')
    regles = [(s.split(":", 1) + [""])[:2] for s in statuts]
    for chemin in fichiers(rapport, motif):
        with ouvrir(chemin) as f:
            for ligne in f:
                m = forme.search(ligne)
                if not m:
                    continue
                statut, adresse = m.group(4), m.group(3)
                if any((statut == s or (s.endswith("xx") and statut[0] == s[0])) and adresse.startswith(debut) for s, debut in regles):
                    quand = datetime.strptime(m.group(1), "%d/%b/%Y:%H:%M:%S %z").timestamp()
                    rapport.noter(REPONSE, "%s %s, réponse %s" % (m.group(2), rapport.code.route(adresse), statut), quand)


def lignes_json(rapport, motif):
    for chemin in fichiers(rapport, motif):
        with ouvrir(chemin) as f:
            for brut in f:
                try:
                    j = json.loads(brut)
                    d = re.sub(r"\.\d+", "", j["date"].replace("Z", "+00:00"))
                    yield j, datetime.strptime(d[:-3] + d[-2:], "%Y-%m-%dT%H:%M:%S%z").timestamp()
                except (ValueError, KeyError, TypeError, AttributeError):
                    continue


PANNES = {"page": "Une page a planté", "figure": "Une figure ne s'affiche pas", "son": "Le son ne part pas", "voix": "La voix ne répond pas",
          "micro": "Problème de micro", "serveur": "Le serveur n'a pas répondu", "code": "Erreur cachée dans la page"}


def lire_pannes(rapport, motif):
    """Moalim : les pannes signalées par le site (pannes_eleves.py). Le compte de l'élève sert à compter, rien de plus."""
    for j, quand in lignes_json(rapport, motif):
        detail = str(j.get("detail") or "")
        m = re.match(r"^([A-Z]{3,7}) (/\S*) — (erreur \d{3}|aucune réponse)$", detail)
        precis = "%s %s, %s" % (m.group(1), rapport.code.route(m.group(2)), m.group(3)) if m else \
            message_technique(detail) or rapport.code.libelle(detail)
        titre = PANNES.get(j.get("type"), "Panne")
        rapport.noter(ECRAN, titre + (" · " + precis if precis else ""), quand, j.get("eleve_id"))


def lire_alertes(rapport, motif):
    """Moalim : les pannes de alertes_admin.jsonl, par leur titre seulement."""
    for j, quand in lignes_json(rapport, motif):
        if j.get("niveau") == "panne":
            rapport.noter(ALERTE, rapport.code.libelle(j.get("titre") or "") or "Alerte à lire dans l'admin", quand)


def collecter(projet, depuis, jusqua):
    def liste(partie, cle):
        return [v.strip() for v in projet.get(partie, cle, fallback="").split("\n") if v.strip()]
    r = Rapport(CodeDuProjet(liste("projet", "code")), depuis, jusqua)
    if not r.code.lu:
        r.non_lus.append("le code du projet (les libellés manquent)")
    travaux = [("le service " + s, lire_systemd, (s,)) for s in liste("sources", "systemd")]
    travaux += [("les journaux pm2", lire_pm2, (m,)) for m in liste("sources", "pm2")]
    travaux += [("le journal nginx", lire_nginx, (m, projet.get("sources", "nginx_statuts", fallback="5xx").split())) for m in liste("sources", "nginx")]
    # pas encore de panne ou d'alerte = pas encore de fichier : normal, sauf si le dossier parent manque aussi
    travaux += [("les pannes des élèves", lire_pannes, (m,)) for m in liste("sources", "pannes_eleves") if glob.glob(m) or not os.path.isdir(os.path.dirname(os.path.dirname(m)))]
    travaux += [("les alertes", lire_alertes, (m,)) for m in liste("sources", "alertes") if glob.glob(m) or not os.path.isdir(os.path.dirname(m))]
    for nom, lire, args in travaux:
        try:
            lire(r, *args)
        except Exception as e:  # noqa: BLE001 - une source illisible n'empêche pas les autres
            print("%s : %s" % (nom, type(e).__name__), file=sys.stderr)
            r.non_lus.append(nom)
    return r


# ── Le mail ────────────────────────────────────────────────────────────────────────────────────────────────────────────
def rediger(nom, r):
    def heure(t, forme="%d/%m à %H:%M"):
        return datetime.fromtimestamp(t, MAROC).strftime(forme)
    jour, types, total = heure(r.jusqua, "%d/%m"), len(r.groupes), r.total()
    if types:
        objet = "[%s] Erreurs du %s : %d %s, %d fois" % (nom, jour, types, "sorte" if types == 1 else "sortes", total)
    else:
        objet = "[%s] %s le %s" % (nom, "Rapport incomplet" if r.non_lus else "Aucune erreur", jour)
    corps = ["%s, du %s au %s (heure du Maroc)." % (nom, heure(r.depuis), heure(r.jusqua)), ""]
    if r.non_lus:
        corps += ["Je n'ai pas pu lire : %s." % ", ".join(r.non_lus), ""]
    if not types:
        corps += ["Aucune erreur dans ce que j'ai lu.", ""]
    for partie in PARTIES:
        groupes = sorted(((t, g) for (p, t), g in r.groupes.items() if p == partie), key=lambda x: (-x[1]["fois"], -x[1]["derniere"]))
        if not groupes:
            continue
        corps.append("%s (%d)" % (partie, sum(g["fois"] for _, g in groupes)))
        for titre, g in groupes[:LIGNES_PAR_PARTIE]:
            comptes = ", %d comptes" % len(g["qui"]) if len(g["qui"]) > 1 else ""
            corps.append("- %d fois%s : %s (dernière fois le %s)" % (g["fois"], comptes, titre, heure(g["derniere"])))
        if len(groupes) > LIGNES_PAR_PARTIE:
            corps.append("- et %d autres sortes" % (len(groupes) - LIGNES_PAR_PARTIE))
        corps.append("")
    corps.append("Ce mail ne contient ni nom, ni numéro, ni message. Le détail reste dans les journaux du serveur.")
    return objet, "\n".join(corps) + "\n"


def lire_reglages(chemin):
    try:
        with io.open(chemin, encoding="utf-8") as f:
            c = json.load(f)
    except (OSError, ValueError) as e:
        raise SystemExit("Réglages du mail illisibles (%s) : %s" % (chemin, type(e).__name__))
    manque = [k for k in ("email_vers", "smtp_utilisateur", "smtp_mot_de_passe") if not c.get(k)]
    if manque:
        raise SystemExit("Mail non réglé : remplir %s dans %s" % (", ".join(manque), chemin))
    return c


def envoyer(c, objet, corps):
    m = EmailMessage()
    m["Subject"], m["From"], m["To"] = objet, c["smtp_utilisateur"], c["email_vers"]
    m["Auto-Submitted"] = "auto-generated"
    m.set_content(corps)
    hote, port = c.get("smtp_hote") or "smtp.gmail.com", int(c.get("smtp_port") or 465)
    contexte = ssl.create_default_context()
    if port == 465:
        s = smtplib.SMTP_SSL(hote, port, context=contexte, timeout=30)
    else:
        s = smtplib.SMTP(hote, port, timeout=30)
    with s:
        if port != 465:
            s.starttls(context=contexte)              # jamais de mot de passe en clair
        s.login(c["smtp_utilisateur"], c["smtp_mot_de_passe"].replace(" ", "") if "gmail" in hote else c["smtp_mot_de_passe"])
        s.send_message(m)


def debut_de_periode(etat, maintenant):
    """Depuis le dernier mail parti (un envoi raté ne perd rien), 24 h la première fois, 72 h au plus."""
    try:
        with io.open(etat, encoding="utf-8") as f:
            dernier = float(json.load(f)["envoye"])
    except (OSError, ValueError, KeyError, TypeError):
        return maintenant - HEURES * 3600
    return max(min(dernier, maintenant), maintenant - HEURES_MAX * 3600)


def main(argv=None):
    a = argparse.ArgumentParser(description="Le mail quotidien des erreurs du serveur")
    a.add_argument("--apercu", action="store_true", help="affiche le mail sans l'envoyer")
    a.add_argument("--projet", default=os.path.join(ICI, "projet.ini"))
    o = a.parse_args(argv)
    projet = configparser.ConfigParser(interpolation=None)
    if not projet.read(o.projet, encoding="utf-8"):
        raise SystemExit("Fichier absent : %s" % o.projet)
    nom, cle = projet.get("projet", "nom"), projet.get("projet", "cle")
    etat = os.path.join(os.environ.get("STATE_DIRECTORY", "/var/lib/rapport-erreurs"), cle + ".json")
    maintenant = time.time()
    if o.apercu:
        objet, corps = rediger(nom, collecter(projet, maintenant - HEURES * 3600, maintenant))
        print("Objet : %s\n\n%s" % (objet, corps))
        return 0
    reglages = lire_reglages(projet.get("projet", "reglages"))
    objet, corps = rediger(nom, collecter(projet, debut_de_periode(etat, maintenant), maintenant))
    for essai in range(3):
        try:
            envoyer(reglages, objet, corps)
            break
        except smtplib.SMTPAuthenticationError:
            print("Mail refusé : adresse ou mot de passe d'application incorrect.", file=sys.stderr)
            return 1
        except Exception as e:  # noqa: BLE001 - réseau : on réessaie, puis on laisse au lendemain
            print("Envoi raté (%d/3) : %s" % (essai + 1, type(e).__name__), file=sys.stderr)
            if essai == 2:
                return 1
            time.sleep(60)
    os.makedirs(os.path.dirname(etat), exist_ok=True)
    with io.open(etat, "w", encoding="utf-8") as f:
        f.write(json.dumps({"envoye": maintenant}))
    print("Mail envoyé : %s" % objet)
    return 0


if __name__ == "__main__":
    sys.exit(main())
