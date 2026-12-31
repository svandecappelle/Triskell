// Langue des messages : écrits en français dans le code, traduits ici si TRISKELL_LANG vaut « en ».
package main

import "os"

func tr(french string) string {
	if english, ok := messages[french]; ok && os.Getenv("TRISKELL_LANG") == "en" {
		return english
	}
	return french
}

var messages = map[string]string{
	"Le fichier contient une erreur de syntaxe : corrigez-la avant d’organiser les imports": "The file contains a syntax error: fix it before organizing the imports",
	"fonction prédéfinie": "built-in function",
	"Ce fichier n’a pas pu être analysé : corrigez d’abord ses erreurs de syntaxe":            "This file could not be analyzed: fix its syntax errors first",
	"Ce fichier contient déjà des tests":                                                      "This file already contains tests",
	"Placez le curseur dans la fonction ou la méthode à tester":                               "Place the cursor in the function or method to test",
	"« %s » ne peut pas être appelée par un test":                                             "“%s” cannot be called by a test",
	"« %s » est générique, et aucun type simple ne convient : le test est à écrire à la main": "“%s” is generic, and no simple type fits: the test must be written by hand",
	"Le type de cette méthode n’est pas connu":                                                "The type of this method is unknown",
	"Test impossible à écrire : %v":                                                           "The test cannot be written: %v",
	"« %s » existe déjà":                                                                      "“%s” already exists",
	"Fonction générique testée avec %s : changez-le si besoin":                                "Generic function tested with %s: change it if needed",
	"// TODO: ajouter les cas à tester.":                                                      "// TODO: add test cases.",
	"Placez le curseur sur le type à compléter":                                               "Place the cursor on the type to complete",
	"« %s » est un alias : placez-vous sur le type d’origine":                                 "“%s” is an alias: go to the original type",
	"« %s » ne peut pas recevoir de méthodes":                                                 "“%s” cannot have methods",
	"« %s » n’est pas une interface que l’on peut implémenter":                                "“%s” is not an interface that can be implemented",
	"%s implémente %s.": "%s implements %s.",
	"à écrire":          "not implemented",
	"« %s » a déjà %s, avec une autre signature que %s":                                           "“%s” already has %s, with a different signature from %s",
	"« %s » implémente déjà %s":                                                                   "“%s” already implements %s",
	"« %s » n’est pas un nom Go valide":                                                           "“%s” is not a valid Go name",
	"Rien à renommer ici":                                                                         "Nothing to rename here",
	"Renommer un paquet n’est pas pris en charge":                                                 "Renaming a package is not supported",
	"« %s » est un nom réservé par Go":                                                            "“%s” is a name reserved by Go",
	"« %s » est défini hors du projet":                                                            "“%s” is defined outside the project",
	"« %s » est aussi utilisé hors du dossier ouvert : %s":                                        "“%s” is also used outside the open folder: %s",
	"Renommage refusé, le code ne compilerait plus : %s (%s)":                                     "Renaming refused, the code would no longer compile: %s (%s)",
	"Renommage refusé : un autre « %s » existe déjà à portée, le code changerait de sens":         "Renaming refused: another “%s” already exists in scope, the meaning of the code would change",
	"Le projet contient des erreurs : vérifiez qu’aucune occurrence n’a été oubliée":              "The project contains errors: check that no occurrence was missed",
	"« %s » apparaît aussi dans des fichiers exclus de cette plateforme, laissés tels quels : %s": "“%s” also appears in files excluded from this platform, left as they are: %s",
	"« %s » servait aussi à satisfaire %s : ce type ne la satisfait plus":                         "“%s” was also used to satisfy %s: this type no longer satisfies it",
}
