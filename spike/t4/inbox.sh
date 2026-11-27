#!/bin/sh
f=/Users/kaiwalya/Documents/Work/MAH/spike/t4/inbox-$1.jsonl; [ -s "$f" ] && { echo "HARNESS: new messages from other sessions:"; cat "$f"; }; exit 0
