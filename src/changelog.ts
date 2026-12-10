/**
 * Historique des versions, affiché depuis le pied de la page Bilan.
 * Règle (voir CLAUDE.md) : à chaque push sur main, ajouter une entrée EN TÊTE de liste,
 * avec le numéro précédent + 0.1 et un court texte sur ce que la mise à jour apporte.
 */
export interface Release {
  version: string
  /** Jour de la mise à jour, AAAA-MM-JJ. */
  date: string
  /** Résumé en une ligne. */
  title: string
  /** Ce qui change pour l'utilisateur, en phrases courtes. */
  changes: string[]
}

export const RELEASES: Release[] = [
  {
    version: '3.0',
    date: '2026-12-10',
    title: 'Alarme forte qui sonne jusqu\'à ce que tu agisses',
    changes: [
      'Quand le temps d\'une tâche est écoulé, à la fin d\'un détour ou d\'une attente, l\'alarme sonne fort et vibre sans s\'arrêter, jusqu\'à ce que tu choisisses quoi faire.',
      'La fin d\'une attente ouvre maintenant un choix : « Je m\'y remets » ou « Juste après ma tâche en cours ».',
      'Tant qu\'un chrono tourne, l\'écran reste allumé pour que l\'alarme puisse sonner. « Essayer », dans les Réglages, la fait entendre 3 secondes.',
    ],
  },
  {
    version: '2.9',
    date: '2026-12-09',
    title: 'Détour sans compter le temps, et la sonnerie sur iPhone',
    changes: [
      'Pendant un détour, le chrono de la tâche s\'arrête : ces 5 minutes ne lui sont plus comptées. Il repart tout seul à la fin du détour, ou quand tu appuies sur « Je reviens ».',
      'Le détour en cours s\'affiche en bas de l\'écran avec les minutes qui restent.',
      'Correction : la sonnerie ne marchait pas sur iPhone. Elle sonne maintenant tant que l\'app est ouverte, même en mode silencieux.',
    ],
  },
  {
    version: '2.8',
    date: '2026-12-09',
    title: 'Ne plus perdre son temps : compte à rebours, « Maintenant », « Plus tard »',
    changes: [
      'Le chrono devient un compte à rebours : à zéro, ça sonne et tu choisis « Fini », « Encore 10 min » (une seule fois) ou « Je reporte le reste ». Une tâche s\'ajoute avec une durée en un appui, ou « Je ne sais pas » : elle part alors pour 15 min.',
      'En haut de la journée, le bandeau « Maintenant » propose la tâche à faire, avec « Démarrer », « Bloqué » et « Changer » ; « Ranger » met les routines d\'abord, puis les petites tâches, puis les grandes, et « On repart d\'ici » montre ce qui rentre encore avant ton heure de fin.',
      'Pendant un chrono : écrire en une ligne ce que tu fais exactement, « Plus tard » pour noter une idée ou une question sans quitter la tâche (à ranger ensuite en tâche, question à poser ou poubelle), « Détour 5 min », « En attente » avec un rappel, et « Je suis coupé » qui garde la tâche en haut.',
      'À la première ouverture de la journée, un écran rappelle « Tu n\'as pas le temps » avec ce qui t\'attend ; la sonnerie se coupe dans les Réglages.',
    ],
  },
  {
    version: '2.7',
    date: '2026-12-09',
    title: 'Planning : toutes les tâches du jour et les routines',
    changes: [
      'Sous « Quelle tâche ? », le planning propose maintenant toutes les tâches du jour choisi, plus quelques-unes de la réserve et des autres jours.',
      'Les routines du jour apparaissent aussi : tu peux leur donner un horaire, qui vaut pour tous leurs jours.',
      'Dans la liste « À heure fixe », une routine se modifie ou perd son heure comme une tâche.',
    ],
  },
  {
    version: '2.6',
    date: '2026-12-08',
    title: 'Deux chronos en même temps',
    changes: [
      'Quand un chrono tourne déjà, en lancer un autre te demande : « En même temps » ou mettre le premier en pause.',
      'Chaque chrono a sa ligne dans le lecteur en bas de l\'écran et se met en pause séparément.',
      'Chaque tâche garde ses vraies heures ; dans le bilan, elle est marquée « en même temps que … » et les heures communes ne sont comptées qu\'une fois dans le total de la journée.',
    ],
  },
  {
    version: '2.5',
    date: '2026-12-08',
    title: 'Emploi du temps : planifier ses tâches à heure fixe',
    changes: [
      'Nouveau bouton « Planning » : un calendrier s\'ouvre sur aujourd\'hui, tu choisis « de 16 h à 17 h » et une tâche existante ou un nouveau nom ; la durée est calculée toute seule.',
      'Les tâches avec une heure passent en tête, de la plus tôt à la plus tard, et deviennent rouges quand leur créneau est dépassé sans être fait.',
      'Dans le bilan, l\'heure réelle reste affichée, avec en petit et en rouge l\'horaire prévu s\'il n\'a pas été respecté.',
      'Une tâche ajoutée arrive maintenant en haut de la liste, juste sous celles qui ont une heure.',
    ],
  },
  {
    version: '2.4',
    date: '2026-11-23',
    title: 'Aucune sauvegarde ne peut plus bloquer l\'app',
    changes: [
      'Chaque élément d\'un fichier de sauvegarde est vérifié avant l\'import : un fichier modifié ou abîmé est refusé, avec l\'endroit du problème.',
      'Si l\'app ne peut plus s\'afficher, un écran de secours remplace la page blanche : revenir à une copie automatique, importer ou exporter tes données.',
    ],
  },
  {
    version: '2.3',
    date: '2026-11-23',
    title: 'L\'app s\'appelle maintenant Dayset, et les sauvegardes sont plus sûres',
    changes: [
      'Nouveau nom : Dayset. Tes données et tes anciens fichiers de sauvegarde restent valables.',
      'Avant d\'importer un fichier, l\'état actuel est gardé dans les copies automatiques : une erreur peut être annulée.',
      'Fermer la feuille de partage sans enregistrer ne compte plus comme un export, et le rappel reste affiché.',
      'Un fichier incomplet ou abîmé est refusé avec un message clair, sans rien effacer.',
    ],
  },
  {
    version: '2.2',
    date: '2026-11-23',
    title: 'Code source ouvert à tous',
    changes: [
      'Rien ne change dans l\'app : son code est maintenant consultable publiquement, avec une explication pour l\'installer soi-même.',
    ],
  },
  {
    version: '2.1',
    date: '2026-11-23',
    title: 'Regarder en arrière les semaines de routines',
    changes: [
      'Dans le menu Routines, des flèches permettent de revenir aux semaines précédentes et de revenir à la semaine en cours.',
      'Chaque routine montre alors ses jours de la semaine choisie, et un appui sur un jour ouvre son détail.',
    ],
  },
  {
    version: '2.0',
    date: '2026-11-21',
    title: 'Correction : choisir un jour dans l\'activité horaire',
    changes: [
      'Sur iPhone, le calendrier se refermait au premier cran de la roue et gardait un mauvais jour : il reste maintenant ouvert jusqu\'à « OK ».',
      'Quand l\'heure choisie est vide pour un jour, l\'app propose les heures où il s\'est passé quelque chose ce jour-là, et signale ce qui a été fait sans heures.',
    ],
  },
  {
    version: '1.9',
    date: '2026-11-21',
    title: 'Icône téléphone, tâches à étapes repérables, activité horaire d\'un autre jour',
    changes: [
      'Les tâches « Partout » ont maintenant une petite icône téléphone, à côté de la maison des tâches « Sur place ».',
      'Dans le résumé du jour, une tâche à étapes cochée d\'un coup affiche « Tâche avec 3 étapes », pour qu\'on sache qu\'elle était découpée.',
      'Activité horaire : un calendrier pour choisir un autre jour, et « Comparer avec un autre jour » pour voir la même heure de deux jours l\'une sous l\'autre.',
    ],
  },
  {
    version: '1.8',
    date: '2026-11-21',
    title: 'Je vais dormir, sur place ou partout, copies automatiques et activité horaire',
    changes: [
      'La journée change quand tu appuies sur « Je vais dormir » (le soir, en haut de la page Jour), ou toute seule à 5 h du matin.',
      'Chaque tâche ou routine peut être « Sur place » (petite maison) ou « Partout », et l\'app fait chaque jour une copie de tes données, à restaurer dans les Réglages.',
      'Sur une tâche découpée, « Finir l\'étape » termine l\'étape en cours et met le chrono en pause ; on peut ajouter des sous-tâches dès la création, noter une tâche faite « Hier », et voir le temps total sur plusieurs jours.',
      'Nouveau : l\'activité heure par heure dans le Bilan, une alerte après 1 h sur une tâche sans durée, un menu des tâches pour remplir un trou, le déplacement d\'une tâche faite sur un autre jour, les routines faites rangées en bas, et la recherche qui trouve les sous-tâches.',
    ],
  },
  {
    version: '1.7',
    date: '2026-11-17',
    title: 'Correction : anciennes tâches finies sans heures par étape',
    changes: [
      'Pour les tâches découpées terminées avant la version 1.4, les étapes restées sans horaire reprennent le créneau de l\'étape chronométrée : elles sont notées faites en même temps.',
      'Le temps total n\'est pas compté deux fois.',
    ],
  },
  {
    version: '1.6',
    date: '2026-11-17',
    title: 'Correction : toutes les étapes d\'une tâche finie dans le résumé',
    changes: [
      'Quand une tâche découpée est terminée, le résumé du jour liste toutes ses étapes, y compris celles sans horaire (avec « heures ? » pour les ajouter).',
      'Le badge indique « Étape 1 sur 3 » : c\'est la position de l\'étape, pas le nombre d\'étapes faites.',
    ],
  },
  {
    version: '1.5',
    date: '2026-11-17',
    title: 'Historique des versions',
    changes: [
      'Le numéro de version est affiché en bas de la page Bilan.',
      'Un appui dessus ouvre la liste de toutes les versions et de ce que chacune a ajouté.',
    ],
  },
  {
    version: '1.4',
    date: '2026-11-17',
    title: 'Les étapes dans le résumé de la journée',
    changes: [
      'Une étape finie apparaît dans « Ma journée » avec ses heures, même si la tâche entière n\'est pas terminée.',
      'Cocher une étape sans chrono demande de quelle heure à quelle heure tu l\'as faite.',
      'On peut corriger les heures d\'une étape ou la remettre à faire depuis le résumé.',
    ],
  },
  {
    version: '1.3',
    date: '2026-11-17',
    title: 'Chrono par étape, routines facultatives, étapes de routine',
    changes: [
      'Sur une tâche découpée, le chrono montre le temps de l\'étape en cours, plus seulement le total.',
      'Une routine peut être facultative : un jour manqué reste vide, pas rouge.',
      'Les routines peuvent avoir des étapes, chacune avec sa durée.',
    ],
  },
  {
    version: '1.2',
    date: '2026-11-16',
    title: 'Barres de la semaine des routines et imprévus',
    changes: [
      'Les barres des routines montrent la semaine en cours avec le nom des jours, et une couleur « faite en retard ».',
      'Une routine non faite peut être rattrapée d\'un appui sur sa barre.',
      'Un imprévu demande ses heures de début et de fin et se comporte comme une tâche normale.',
    ],
  },
  {
    version: '1.1',
    date: '2026-11-16',
    title: 'Corriger le résumé de la journée',
    changes: [
      'Chaque ligne du résumé peut être modifiée : heures, temps, ou « finalement pas faite ».',
      'Rouvrir une tâche retire le temps saisi au moment de la cocher.',
    ],
  },
  {
    version: '1.0',
    date: '2026-11-16',
    title: 'Trous dans la journée et recherche',
    changes: [
      'Le bilan signale les moments sans rien d\'enregistré et permet de les remplir.',
      'Un résultat de recherche amène directement à la tâche, sur son jour.',
    ],
  },
  {
    version: '0.9',
    date: '2026-11-16',
    title: 'Heures de début et de fin, résumé du jour',
    changes: [
      'Cocher une tâche sans chrono demande de quelle heure à quelle heure tu l\'as faite.',
      'Le bilan affiche « Ma journée » : ce que tu as fait, à quelle heure et combien de temps.',
    ],
  },
  {
    version: '0.8',
    date: '2026-11-15',
    title: 'Analyse du temps réel',
    changes: [
      'Retour immédiat en cochant : temps réel face à l\'estimation.',
      'Statistiques par routine (durée habituelle, régularité, tendance) et précision par catégorie.',
      'L\'app propose d\'ajuster une estimation qui ne colle plus à la réalité.',
    ],
  },
  {
    version: '0.7',
    date: '2026-11-15',
    title: 'Heure fixe',
    changes: ['Une tâche ou une routine peut avoir une heure prévue, signalée « en retard » une fois dépassée.'],
  },
  {
    version: '0.6',
    date: '2026-11-15',
    title: 'Tout se range en glissant',
    changes: [
      'Routines, sous-tâches et tâches de la réserve se réordonnent par glisser-déposer.',
      'Les sous-tâches s\'affichent dans un volet sous chaque tâche ; leur nom et leur durée se modifient.',
    ],
  },
  {
    version: '0.5',
    date: '2026-11-15',
    title: 'Routines archivées et date de fin',
    changes: [
      'Les routines archivées restent visibles et peuvent être réactivées.',
      'Une routine peut avoir une date de fin, avec le nombre de jours restants.',
      'Supprimer une tâche l\'efface complètement.',
    ],
  },
  {
    version: '0.4',
    date: '2026-11-14',
    title: 'Gestes de glissement et durées en heures',
    changes: [
      'Glisser une ligne vers la gauche pour supprimer, reporter ou récupérer, avec annulation.',
      'Les durées se saisissent en heures et minutes.',
      'Le temps disponible par jour devient facultatif.',
    ],
  },
  {
    version: '0.3',
    date: '2026-11-14',
    title: 'Mise en ligne',
    changes: ['L\'application est publiée sur GitHub Pages et s\'installe sur le téléphone.'],
  },
  {
    version: '0.2',
    date: '2026-11-14',
    title: 'Sous-tâches, report et frise',
    changes: [
      'Découper une tâche en sous-tâches.',
      'Glisser une tâche pour la reporter ; frise du temps réel de la journée.',
      'Question « chrono oublié ? » après 3 heures, et rappel de sauvegarde.',
    ],
  },
  {
    version: '0.1',
    date: '2026-11-13',
    title: 'Première version',
    changes: [
      'Vue du jour, réserve, routines, chrono et bilan de la semaine.',
      'Les tâches non terminées partent en réserve au lieu de disparaître.',
      'Fonctionne hors ligne, les données restent sur l\'appareil.',
    ],
  },
]

export const CURRENT_VERSION = RELEASES[0].version
