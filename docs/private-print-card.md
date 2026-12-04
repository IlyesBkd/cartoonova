# Fiche privée après validation client

La route `confirm-poster` remplace uniquement le miroir Telegram d’une validation physique restant à imprimer. Elle réutilise le gagnant de la transaction de réponse (`FOR UPDATE`, version de l’invitation, `changed`) : pas de tâche de rattrapage, ni de deuxième notification texte. Le webhook Discord garde son embed habituel ; le client ne reçoit pas la fiche.

Avant mise en service, vérifier en lecture seule l’identité du bot opérationnel attendu (`getMe`) **et** le chat d’Ilyes (`getChat`, type `private`). Épingler l’identifiant numérique de ce bot dans `CARTOONOVA_NOTIFY_TELEGRAM_BOT_ID` en production, indépendamment de `CARTOONOVA_NOTIFY_TELEGRAM_TOKEN`. Garder le `CARTOONOVA_NOTIFY_TELEGRAM_CHAT_ID` privé et le sujet Commandes & support existants. Ne pas utiliser un autre bot, un groupe ou un client pour un essai.

À chaque fiche : vérifier ces deux identités avant de lire l’image, télécharger et valider le portrait accepté, relire la commande, puis transmettre les octets via un seul `sendPhoto`. Les coordonnées proviennent de la livraison enregistrée, pas du pays IP. Un champ manquant est signalé dans la légende. Un refus ou un reçu incertain ne déclenche pas de nouvel envoi : vérifier le sujet privé et la commande avant toute action manuelle. Aucune commande imprimeur n’est lancée.

Test isolé : `node --test tests/private-print-card.test.mjs` (image artificielle et transports simulés).
Mode outbox optionnel : voir `docs/site-telegram-outbox.md` pour les refus explicites repris à dix minutes, les reçus incertains bloqués et la procédure de bascule.
