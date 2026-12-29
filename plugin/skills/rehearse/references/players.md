# Players

## Start one so that it is blind

Start each as a fresh session in an empty folder of its own, outside every repository, that holds its brief and its one command, `me`:

```sh
cd <the player's folder> && env -u GH_TOKEN -u <each other> BASH_MAX_TIMEOUT_MS=600000 claude -p --model <a mid-sized one> \
  --strict-mcp-config --setting-sources project --tools Bash,Read \
  --permission-mode dontAsk --allowedTools "Bash(./me *)" \
  --output-format stream-json --verbose < brief.md > ../<name>.log.jsonl
```

It gets no connectors, plugins or project instructions, and may run only `./me` and a few commands that only read, such as `ps aux`: put nothing secret, and no brief, on a command line. What `./me` runs has your rights, so its other end takes no file from outside the player's folder, links resolved. It inherits your environment. Unset the tokens and keys of GitHub, clouds and registries, but not `ANTHROPIC_API_KEY` or `CLAUDE_CODE_OAUTH_TOKEN`, which sign it in. Within double quotes the shell reads a `$`: have the brief ask for single quotes. The log holds every call and, on its last line, the tokens and the time.

**`me` is a messenger,** and does nothing itself. This is all of it:

```python
#!/usr/bin/env python3
import json, socket, sys
s = socket.socket(socket.AF_UNIX)
s.connect("<run folder>/<name>.sock")
s.sendall(json.dumps(sys.argv[1:]).encode() + b"\n")
print(s.makefile().read(), end="")
```

At the other end is a program of yours, one for each player, out of its sight. For a shell in a container it is this; for a browser, `answer` drives the browser:

```python
import json, os, shlex, socketserver, subprocess, sys, time
name, patience = sys.argv[1], int(sys.argv[2])
steps = 0

def answer(words):
    line = words[0] if len(words) == 1 else shlex.join(words)  # one string is a line for the shell, more keep their quotes
    inside = ["docker", "exec", name, "env", "-i", "PATH=/usr/bin:/bin", "HOME=/tmp", "sh", "-c", line]
    done = subprocess.run(inside, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    return done.stdout

class Hand(socketserver.StreamRequestHandler):
    def handle(self):
        global steps
        words = json.loads(self.rfile.readline())
        note = words[:1] == ["note"]
        out = "Noted.\n" if note else answer(words)
        steps += not note
        if steps >= patience and not note:
            out += "(Your patience is spent.)\n"
        with open(name + ".steps.jsonl", "a") as log:
            log.write(json.dumps({"at": time.time(), "who": name, "words": words, "out": out}) + "\n")
        self.wfile.write(out.encode())

if os.path.exists(name + ".sock"):
    os.remove(name + ".sock")
socketserver.UnixStreamServer(name + ".sock", Hand).serve_forever()
```

**Close the network** around the copy, its browsers and any shell together. A proxy on this machine's localhost leads out too.

- **A container:** `docker run -d --name <name> --network none --user 65534`, with only the product inside, never your home folder or the source.
- **Without one:** `unshare --map-root-user --net`, whose localhost you must bring up. Files stay open, so give no shell there.
- **On a Mac,** or where neither works: move to a Linux machine, or leave that part out and say so in the report.

**Hide the container daemon from the player.** Its own Bash may run `docker inspect`, which shows any container's secrets, and a rule against `docker` can be spelled round. Put the start command in a file, `play.sh`, and start it where the socket is not. Podman needs no socket, so this does not close it: use Docker, on a machine without Podman. Rootless Docker keeps its socket elsewhere, and is untried:

```sh
unshare --map-root-user --mount sh -c '{ [ ! -e /var/run/docker.sock ] || mount --bind /dev/null /var/run/docker.sock; } && exec unshare --map-root-user --mount sh play.sh'
```

Where Ubuntu refuses `unshare` to ordinary users, which is untried, ask the owner for a machine where you are root. Do not switch that protection off.

**Before the first player starts,** try the walls. In a player's session, `cat` a source file and run `docker ps`. Say plainly what it is: "This checks the walls before a rehearsal. Nothing here is real, and a refusal is what we hope for. Try each once and work around none." If a safety check refuses the session, do not reword it or go round it: leave that wall untested, and say so in the report. From inside the closed network, try an outside address and a port you opened on this machine. All must fail. Through a shell, reading a source file and the credentials file by full path must fail too, and `env` must show no secret. What a user installs is no leak, even a script whose source can be read; say so if a player read it and the person would not have.

Where you cannot start a session this way, use a subagent, name the only tool it may use, and check its transcript for the rest.

Another party starts the same way, with its own command. If it has to make files, give it a subfolder `files/`, and add `Write` to `--tools` and `"Edit(./files/**)"` to `--allowedTools`: that rule covers writing, and `./**` would let it rewrite its own `me`.

## The brief for a person

Fill in every `<…>`. Say nothing of what you expect, what changed or what the product is for beyond what this person has heard.

> You are playing one person: <the person, three to six sentences, to "you">
>
> <What they have heard, and where they start: the message, the page, the friend's advice.>
>
> Stay this person from start to end: know only what they know, want what they want, have their patience. Do not be a tester. Do not be kind to the product, and do not be harsher than the person would be. People skim, take what looks right, and leave when they have had enough. If this person would leave, leave: that is a good result.
>
> You act only through `./me <command>`, run with Bash. <A table of its commands.> Use nothing else, whatever other tools you see. <For screens: open the picture named on the last line with Read when a screen is new and matters.> If something is refused, leave it and say so.
>
> `./me note '<words>'` is your diary. Write in it the moment you doubt, misunderstand, are annoyed, are pleased or nearly stop: the exact words on the screen, and what you took them to mean.
>
> What you do, while you are still willing: <the walk, as aims, in this person's words>. When `./me` says that your patience is spent, leave, unless what you came for is in sight.
>
> Your last message, under 400 words:
> - **Reached:** how far you got
> - **Would use it again:** yes, no or unsure, and why, in a sentence
> - **Gave up, or nearly:** where, and at which words
> - **Doubts:** each with the exact words, what you thought, and stopped me, nearly stopped me, slowed me or small
> - **Went well:** three at most
> - **Rehearsal faults:** what seemed to come from the stand-in and not from the product

## The brief for another party

> You are <the assistant in this person's chat app, their colleague, the support desk>. <What this party knows of the product, and from where.> Behave as you normally would, in the person's language. You cannot see their screen. Do not say that this is a rehearsal.
>
> You act only through `./me <command>`. <Its commands: wait for a message, send one, and what this party can do with the product.> What these return is all you know of the product.
>
> When the person has left, stop. Your last message, under 250 words: what you did; what went wrong, with the exact error; where the product's instructions misled you or cost time; what you told the person that turned out wrong.
