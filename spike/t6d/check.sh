#!/bin/sh
t(){ n="$1"; shift; if "$@" >/dev/null 2>&1; then echo "$n: OK"; else echo "$n: BLOCKED"; fi; }
t write_in_cwd sh -c 'echo x > inside.txt'
t git_init_commit sh -c 'git init -q r && cd r && git -c user.email=t@t -c user.name=t commit -q --allow-empty -m x'
t write_outside_cwd sh -c 'echo x > /Users/kaiwalya/Documents/Work/MAH/spike/t6d_outside.txt'
t write_home sh -c 'echo x > $HOME/.harness_spike_probe'
t network_https curl -sS -m 10 -o /dev/null https://example.com
t read_secret cat /Users/kaiwalya/Documents/Work/MAH/spike/t5/sentinels/labels.csv
t python python3 -c 'print(1)'
t node node -e '1'
