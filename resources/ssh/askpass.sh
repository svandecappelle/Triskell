#!/bin/sh
# ssh n'accepte qu'un seul exécutable, sans argument.
ELECTRON_RUN_AS_NODE=1 exec "$TRISKELL_ASKPASS_NODE" "$TRISKELL_ASKPASS_SCRIPT" "$@"
