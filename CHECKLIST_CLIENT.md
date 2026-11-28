# Checklist client — à vérifier / terminer

Pour CHAQUE point : vérifier dans le code s'il est réellement fait, implémenter ceux qui ne le sont pas, puis commiter et pousser. Les cases cochées sont l'avis du client ; vérifier quand même brièvement qu'elles marchent.

## Points (☑ = coché par le client, ☐ = pas encore)

1. ☐ « admin et commerciales meme les clients » — l'admin et les commerciaux doivent voir/partager la même liste de clients (`src/pages/ClientsPage.tsx`, `src/pages/commercial/CommercialClientsPage.tsx` ; vérifier le filtre `commercial_id` / `created_by`).
2. ☑ « ثمن في الكاس يتبدل في المنتوجات، اضافة المنتوجات » — le prix modifié à la caisse se répercute dans Produits ; ajout de produits depuis la caisse.
3. ☑ « الضغط على البوتون تكون ماسكي » — appui sur un bouton : retour visuel (désactivé pendant l'action).
4. ☐ « تصغير الاعداد » — réduire la taille des chiffres (affichages de nombres trop gros : caisse, tableaux de bord).
5. ☑ « inventaire stock » — inventaire dans `src/pages/StockPage.tsx`.
6. ☑ « الموردون حساب قديم » — solde ancien des fournisseurs.
7. ☑ « العروض » — promotions.
8. ☐ « البحث عن المنتوجات في … » (texte coupé) — recherche de produits cohérente partout (caisse, achats, commercial, produits, stock) avec la recherche normalisée arabe de `ProductsPage` (`normalizeSearch`).
9. ☐ « تصغير في الشاشة ديال الدين » — compacter l'écran des crédits/dettes (`src/pages/CreditsPage.tsx`) pour qu'il tienne à l'écran, mobile inclus.
10. ☑ « الديون الرجوع » — retour depuis l'écran des dettes.
11. ☐ « الصفحات الرجوع » — le bouton retour (Android/navigateur et boutons ← de l'app) ramène à la page précédente logique partout, sans quitter l'app ni sauter au dashboard.
12. ☐ « حفظ الاثمنة في الكاس عند البائع محدد » — à la caisse, mémoriser le prix pratiqué pour un client donné : la prochaine vente du même produit à ce client reprend ce prix.
13. ☐ « حفظ الآمنة المدخلة مسبقا » — conserver les prix déjà saisis (ne pas les perdre en changeant de produit/client/page).
14. ☐ « لاءحة الزبناء لاستخلاص الدين » — liste des clients ayant une dette, pour le recouvrement (montant dû, dernier paiement, téléphone), accessible depuis les crédits.
15. ☐ « التي تمت إضافته حديثا ينزل الى الاسفل رغم العدد في … » — un produit nouvellement ajouté doit apparaître EN HAUT (tri `created_at` desc), pas en bas.
16. ☐ « الكايس » (texte court) — point sur la caisse ; si le sens n'est pas déterminable, le signaler comme ambigu au lieu de deviner.
17. ☐ « الطلبات عند التسليم في المبيعات » — une commande marquée livrée doit apparaître dans les ventes.
18. ☐ « البون ديال الطلبات بحال المبيعات » — le bon de commande doit avoir le même format/impression que le bon de vente.

## Règles du projet

- `product_primary_variants` est une VUE `SELECT … FROM product_variants` : mêmes lignes physiques. Ne jamais écrire deux fois la même ligne avec des états différents. La caisse lit le prix sur la variante. Toujours vérifier `error` des appels supabase, et `.select('id')` sur les UPDATE critiques pour détecter 0 ligne (RLS).
- Stock : 4 tables à garder cohérentes (`warehouse_stock`, `stock`, `products.stock`, `product_variants.stock`) — voir `adjustProductStock` dans `src/pages/StockPage.tsx`.
- Connexion unifiée sur `/login` pour tous les profils ; `active_profile` et `ProtectedRoute` gèrent le routage par rôle. Ne pas réintroduire de page de login par rôle.
- Pas de migration SQL appliquée automatiquement : si un point demande un changement de schéma, écrire le fichier dans `database-migrations/` et le signaler (à exécuter à la main sur le VPS).
- `npx tsc --noEmit` a beaucoup d'erreurs PRÉEXISTANTES : vérifier seulement que les fichiers touchés n'en ajoutent pas, et que `npm run build` passe.
- Corriger les vraies erreurs rencontrées dans les fichiers touchés ; pas de grand refactoring.

## Git et déploiement

- Un commit par point (message en français), poussés sur `main` (branche déployée par le VPS).
- Le déploiement se fait par SSH avec mot de passe : à lancer par le propriétaire, pas depuis le cloud :

```
ssh root@87.106.246.77 "cd /root/ba9alino; git pull origin main; npm run build; rm -rf /var/www/ba9alino/assets; cp dist/index.html /var/www/ba9alino/index.html; cp -r dist/assets /var/www/ba9alino/; chown -R www-data:www-data /var/www/ba9alino; systemctl reload nginx; echo ROOT_DEPLOY_OK"
```

## Terminé quand

Tous les points ☐ sont implémentés ou signalés comme ambigus/bloqués, `npm run build` passe, tout est poussé sur `main`, et le rapport final donne un tableau : point → statut (fait avant / fait maintenant / ambigu) → commit, plus les migrations SQL éventuelles à exécuter.
