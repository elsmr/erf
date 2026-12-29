# app.toml, the manifest of an app: its fields, which are also the options of erf.apps.<id>, and which version of the
# manifest this is. After a change here, make apps/manifest-1.schema.json again; checks/35-own-apps-eval.sh says how.
# Once a release has that file, any change to the fields is a new version of the manifest.
{ lib }:
let
  inherit (lib) mkOption types;
  # Below: people (1000-29999), nixbld (30001-30032). Above: systemd's dynamic users, nobody.
  uids = {
    min = 31000;
    max = 59999;
  };
  # Where the servers of apps that people sign in to with the box find it: `port` is on the box's loopback, `address` what
  # their containers think it is, one that is for examples and leads nowhere. See egress.nix and server/oauth.ts.
  # `httpsPort`: the same with HTTPS, when the box has an address for that; see address.nix.
  signInDoor = {
    port = 65080;
    httpsPort = 65443;
    address = "192.0.2.1";
  };
  # Where other apps find an app, by its id: in a range for trying out networks, that nobody has. See egress.nix.
  appNetwork = "198.18.0.0/15";
  inAppNetwork =
    uid: "198.18.${toString ((uid - uids.min) / 256)}.${toString (lib.mod (uid - uids.min) 256)}";
  # Of the box itself: looking up names, for the apps as well (egress.nix), and Avahi, which announces the box's name.
  boxPorts = {
    tcp = [
      53
      signInDoor.port
    ];
    udp = [
      53
      5353
      51820
    ];
  };
  size = types.strMatching "[0-9]+[KMGT%]";
  amount = types.strMatching "[1-9][0-9]*[KMGT]";
  domain = "([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]";
  website = types.strMatching domain;
  address = types.strMatching "((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])";

  # A set with only names that `isRight` takes, given all of them.
  named =
    isRight: type:
    types.addCheck (types.attrsOf type) (value: lib.isAttrs value && isRight (lib.attrNames value))
    // {
      # Nix makes the type of an option with submodules again, and would leave out the check.
      substSubModules = modules: named isRight (type.substSubModules modules);
    };
  words = lib.all (name: builtins.match "[a-z][a-z0-9-]*" name != null);
  # They end up in restic's patterns, and in tags that are separated by commas.
  plainPaths =
    paths:
    lib.all (
      path:
      path == "."
      ||
        builtins.match "[A-Za-z0-9._ -]+(/[A-Za-z0-9._ -]+)*" path != null
        && !lib.any (part: part == "." || part == "..") (lib.splitString "/" path)
    ) paths
    && !lib.any (path: lib.any (other: lib.hasPrefix "${path}/" other) paths) paths;
  # They are also in the environment of what starts the app, for some of which that would mean something.
  secretNames = lib.all (
    name:
    builtins.match "[A-Za-z_][A-Za-z0-9_]*" name != null
    &&
      builtins.match "(LD|BASH|GLIBC|DOCKER|COMPOSE)_.*|ENV|HOME|IFS|PATH|PS4|SHELLOPTS|BASHOPTS|APP_URL|PUBLIC_URL|SIGN_IN_.*|ACCOUNT_.*" name
      == null
  );
  # Nor one of the variables of erf-up in modules/realms.nix.
  inputNames = names: secretNames names && lib.all (name: lib.toUpper name == name) names;
  # On the app's own address. For the proxy, which would do more with other signs.
  path = types.strMatching "/[A-Za-z0-9._~-]+(/[A-Za-z0-9._~-]+)*/?";
  line = types.strMatching "[^\n]+";
  # For people. The limit is only in the schema, so for files: Nix counts bytes, and host.nix may say more.
  text = max: types.str // { inherit max; };
  textLine = max: line // { inherit max; };
  # What can't be seen, or changes the direction of the text around it.
  oddCharacters = "\\u0000-\\u001f\\u007f-\\u009f\\u00ad\\u061c\\u180e\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff\\udb40";
  reason = mkOption {
    type = types.nullOr (textLine 300);
    default = null;
    description = "Why the app needs this: one line in plain words, for the box's people.";
  };
  part = mkOption {
    type = types.nullOr (types.strMatching "[a-zA-Z0-9][a-zA-Z0-9._-]*");
    default = null;
    example = "jellyfin";
    description = "The service in compose.yml that `command` runs in.";
  };
  link =
    description:
    mkOption {
      type = types.nullOr (types.strMatching "https://${domain}(/[!-~]*)?");
      default = null;
      inherit description;
    };

  fields =
    { ... }:
    {
      options = {
        version = mkOption {
          type = types.nullOr (types.strMatching "[0-9A-Za-z][0-9A-Za-z._+-]*-[1-9][0-9]*");
          default = null;
          example = "4.0.1-2";
          description = "The maker's version, then our own number for it, from 1: any change to a file of the app is a new version. An own app can do without.";
        };
        name = mkOption {
          type = text 40;
          description = "What people call it.";
        };
        description = mkOption {
          type = text 160;
          default = "";
          description = "One line under its name.";
        };
        ports = mkOption {
          type = named words (
            types.submodule (
              { name, ... }:
              {
                options = {
                  port = mkOption {
                    type = types.port;
                    description = "The port in compose.yml. The box may give another.";
                  };
                  protocol = mkOption {
                    type = types.enum [
                      "tcp"
                      "udp"
                    ];
                    default = "tcp";
                  };
                  name = mkOption {
                    type = types.nullOr (text 60);
                    default = null;
                    example = "Phones that send their photos";
                    description = "What it is for, for the box's people.";
                  };
                  path = mkOption {
                    # It follows the port in an address, where anything but a slash could make it another host.
                    type = types.nullOr (types.strMatching "/[!-~]*");
                    default = if name == "web" then "/" else null;
                    defaultText = "/ for web";
                    description = "The page that opens first, if it has pages.";
                  };
                };
              }
            )
          );
          description = "Every port that compose.yml may publish. `web` is the page that Open uses, and port 80 for other apps.";
        };
        links = {
          website = link "The maker's website.";
          docs = link "The maker's explanation of how to use it.";
          source = link "Where its code is.";
          releases = link "Where the maker says what is new.";
          compose = link "The maker's own Compose file.";
        };
        uid = mkOption {
          type = types.nullOr (types.ints.between uids.min uids.max);
          default = null;
          description = "Its user on the box, for an app of the catalog. Leave it out of any other: the box gives one. It keeps the first that it had, whatever this says later.";
        };
        user = mkOption {
          type = types.ints.u16;
          default = 0;
          example = 911;
          description = "Who the app runs as in its containers, for when it changes that itself after the start. In a shared folder, other apps can then also open what it keeps to itself. `user` in compose.yml goes first.";
        };
        devices = mkOption {
          type = named (lib.all (name: builtins.match "/dev/[A-Za-z0-9/_:-]+" name != null)) (
            types.submodule { options = { inherit reason; }; }
          );
          default = { };
          example = {
            "/dev/dri".reason = "To convert films on the graphics chip.";
          };
          description = "Devices that compose.yml may ask for; left out on a box that doesn't have them.";
        };
        hostNetwork = mkOption {
          type = types.nullOr (types.submodule { options = { inherit reason; }; });
          default = null;
          description = "When it is there, compose.yml may use the box's network directly (network_mode: host), for discovery at home.";
        };
        startTimeout = mkOption {
          type = types.ints.positive // {
            max = 3600;
          };
          default = 180;
          description = "Seconds until every part of the app must be healthy, at most an hour.";
        };
        secrets = mkOption {
          type = named secretNames (types.strMatching "[$][{](password|hex|base64):[1-9][0-9]{1,2}[}]");
          default = { };
          example = {
            DB_PASSWORD = "\${password:32}";
          };
          description = "Made once by the box, never asked or shown; compose.yml uses them as \${NAME}. \${password:N}: N letters and digits; \${hex:N} and \${base64:N}: N random bytes, written that way. N is 10 to 999.";
        };
        settings = mkOption {
          type = named secretNames (types.strMatching "[^\n]*");
          default = { };
          example = {
            IMMICH_VERSION = "v4";
          };
          description = "Values for \${NAME} in compose.yml, and of the .env that it reads. Everyone with the box's settings can see them: what is secret goes under `secrets` or `inputs`.";
        };
        mounts = mkOption {
          type = types.attrsOf (types.strMatching "[A-Za-z0-9._ -]+(/[A-Za-z0-9._ -]+)*");
          default = { };
          example = {
            "/path/to/media" = "media";
          };
          description = "For a path in compose.yml that is not next to it, such as an example to fill in: the app's own folder that takes its place.";
        };
        leaveOut = mkOption {
          type = types.listOf line;
          default = [ ];
          example = [ "docker.sock" ];
          description = "What compose.yml asks for and the app has to do without, and the dashboard says so: docker.sock, a path, device, right (cap_add) or port (53/udp), a field such as privileged, or networks.<name> and volumes.<name>. A refusal says what to write here.";
        };
        inputs = mkOption {
          type = named inputNames (
            types.submodule {
              options = {
                kind = mkOption {
                  type = types.enum [
                    "secret"
                    "text"
                    "choice"
                    "choices"
                    "yes-no"
                  ];
                  description = "secret: a password or key, never shown again; choice and choices: one, or one or more, of `options`.";
                };
                name = mkOption {
                  type = textLine 60;
                  example = "Languages of your papers";
                  description = "What it is, for the box's people.";
                };
                description = mkOption {
                  type = types.nullOr (textLine 500);
                  default = null;
                  description = "What it is for, and what happens without it.";
                };
                link = link "Where to get it.";
                required = mkOption {
                  type = types.bool;
                  default = false;
                  description = "Without it, or a default, the app can't be installed.";
                };
                options = mkOption {
                  type = named (lib.all (value: builtins.match "[A-Za-z0-9._:/+-]+" value != null)) (textLine 60);
                  default = { };
                  example = {
                    nld = "Dutch";
                  };
                  description = "What there is to choose from: as the app gets it, and what people see.";
                };
                default = mkOption {
                  type = types.nullOr line;
                  default = null;
                  example = "eng nld";
                  description = "As the app gets it. Not for a secret.";
                };
              };
            }
          );
          default = { };
          description = "What only the box's people know, asked when installing; compose.yml uses it as \${NAME}: choices with a space in between, yes-no as true or false, and empty when there is nothing. A secret one only in `environment`.";
        };
        login = mkOption {
          default = null;
          description = "Sign-in for downloading images that are not public.";
          type = types.nullOr (
            types.submodule {
              options = {
                registry = mkOption {
                  type = types.str;
                  example = "docker.io";
                  description = "Where its images are.";
                };
                username = mkOption { type = types.str; };
                secret = mkOption {
                  type = types.strMatching "[a-z0-9-]+";
                  description = "The app's id: the file with the token in /var/lib/erf/secrets has that name.";
                };
              };
            }
          );
        };
        signIn = mkOption {
          type = types.nullOr (
            types.submodule {
              options = {
                callbacks = mkOption {
                  # Without a dot it could be `javascript:`.
                  type = types.listOf (types.strMatching "/[!-~]*|[a-z][a-z0-9+-]*\\.[a-z0-9.+-]*:/[!-~]*");
                  example = [
                    "/auth/login"
                    "app.immich:///oauth-callback"
                  ];
                  default = [ ];
                  description = "Where people come back to: a path on the app's own address, or the address of a phone app, which has a dot in what is before the colon.";
                };
                signOut = mkOption {
                  type = types.nullOr (types.strMatching "/[!-~]*");
                  default = null;
                  example = "/api/oauth/backchannel-logout";
                  description = "The path where it hears from the box that someone signed out (back-channel logout), if it can.";
                };
                door = mkOption {
                  type = types.bool;
                  default = false;
                  description = "At its https address, only who is signed in to the box gets to the app. For one without a sign-in of its own, or that takes a name in `header`. Its port is closed then, and compose.yml gets \${SIGN_IN_DOOR}, to turn off a sign-in of its own; what is in `environment` with it is left out otherwise. Without an https address the app stays as it is.";
                };
                header = mkOption {
                  # Not one that means something to the proxy or the browser.
                  type = types.nullOr (types.strMatching "(Remote|X)-[A-Za-z0-9]+(-[A-Za-z0-9]+)*");
                  default = null;
                  example = "Remote-User";
                  description = "With `door`: in which header the app gets the username of who is signed in.";
                };
                open = mkOption {
                  type = types.listOf path;
                  default = [ ];
                  example = [ "/rest/" ];
                  description = "With `door`: paths that stay open, without `header`, for phone apps that sign in with a password of the app. One that ends in a / is all that is under it.";
                };
                inherit part;
                command = mkOption {
                  type = types.listOf types.str;
                  default = [ ];
                  description = "For an app that keeps this in its database: tells it about the box, once every part is healthy and after the command of `account`, with \$SIGN_IN_URL, \$SIGN_IN_ID, \$SIGN_IN_SECRET, \$ACCOUNT_NAME, \$ACCOUNT_EMAIL and all of `secrets` in its environment. Runs again until it succeeds, and when the box has another address. `part` only reaches the box with one of the first three in its `environment`.";
                };
              };
            }
          );
          default = null;
          description = "How people sign in with their account of the box. With `callbacks` by OpenID Connect: compose.yml gets \${SIGN_IN_URL} (the issuer), \${SIGN_IN_ID} and \${SIGN_IN_SECRET}; what is in `environment` with one of these is left out when that is off. \${ACCOUNT_NAME} is who installs the app, as it gets to know them.";
        };
        public = mkOption {
          type = types.nullOr (
            types.submodule {
              options = {
                paths = mkOption {
                  type = types.listOf path;
                  default = [ ];
                  example = [
                    "/share/"
                    "/api/"
                  ];
                  description = "What strangers need for the links that people share, or other services to reach it: only this is open to everyone, unless an Admin opens all of the app. One that ends in a / is all that is under it.";
                };
                except = mkOption {
                  type = types.listOf path;
                  default = [ ];
                  example = [ "/api/auth/" ];
                  description = "What stays closed of `paths`, such as signing in.";
                };
                signIn = mkOption {
                  type = types.listOf path;
                  default = [ ];
                  example = [ "/api/auth/login" ];
                  description = "Where its own sign-in page sends a password: the box limits how often strangers can try that when all of the app is open.";
                };
              };
            }
          );
          default = null;
          description = "For when it is open to everyone on the internet. compose.yml gets \${PUBLIC_URL}, its address for that; while it is not open, the same as \${APP_URL}.";
        };
        account = mkOption {
          type = types.nullOr (
            types.submodule {
              options = {
                password = mkOption {
                  type = line;
                  example = "PASSWORD";
                  description = "Its password: the name of one under `secrets`, made with \${password:N}.";
                };
                name = mkOption {
                  type = types.strMatching "([$][{]ACCOUNT_NAME[}](@[a-z0-9.-]+)?)?";
                  default = "\${ACCOUNT_NAME}";
                  example = "\${ACCOUNT_NAME}@people.invalid";
                  description = "What people sign in with. The start is who installs the app; behind it can only be what makes it an email address, for an app that wants one. Empty for an app that only asks for the password.";
                };
                key = mkOption {
                  type = types.nullOr line;
                  default = null;
                  example = "API_KEY";
                  description = "The key that other apps use it with, if people have to copy that: also a name under `secrets`.";
                };
                inherit part;
                command = mkOption {
                  type = types.listOf types.str;
                  default = [ ];
                  description = "Makes the account, once every part is healthy, with \$ACCOUNT_NAME and all of `secrets` in its environment. Runs again until it succeeds once, so it looks first whether the account is there. Without it, compose.yml is enough to make the account.";
                };
              };
            }
          );
          default = null;
          description = "The first account, which the box makes when it installs the app: it shows the name and the password to Admins. compose.yml gets the name as \${ACCOUNT_NAME}; empty where someone made an account before the app had this.";
        };
        limits = {
          memory = mkOption {
            type = size;
            default = "25%";
            description = "Ceiling for all of the app together, not a reservation.";
          };
          disk = mkOption {
            type = size;
            # So that one app alone can't take the last space from the others' databases.
            default = "90%";
            example = "50G";
            description = "Its data and its images together.";
          };
        };
        needs = {
          memory = mkOption {
            type = types.nullOr amount;
            default = null;
            example = "2G";
            description = "What all of the app takes in ordinary use, about.";
          };
          disk = mkOption {
            type = types.nullOr amount;
            default = null;
            example = "5G";
            description = "Its images and its own data, about, without people's own files.";
          };
        };
        folders = mkOption {
          type = named plainPaths (
            types.submodule {
              options = {
                kind = mkOption {
                  type = types.enum [
                    "settings"
                    "data"
                    "media"
                    "cache"
                  ];
                  description = "settings and data: backed up unless someone turns it off; media: only when someone turns it on; cache: never, the app can make or download it again.";
                };
                name = mkOption {
                  type = types.nullOr (text 60);
                  default = null;
                  example = "Photos and videos";
                  description = "What it is, for the box's people.";
                };
                share = mkOption {
                  type = types.nullOr (
                    types.enum [
                      "useful"
                      "risky"
                    ]
                  );
                  default = null;
                  description = "A hint for who thinks of letting other apps use it: useful, as for films, or risky, as for a database. People decide.";
                };
                writes = mkOption {
                  type = types.bool;
                  default = true;
                  description = "A hint: false when the app only has to read what is in it.";
                };
                inherit reason;
              };
            }
          );
          default = { };
          description = "Folders in the app's data that are not like the rest of it, which counts as data.";
        };
        ingress.from = mkOption {
          # The rest is only for people to choose; see modules/apps.nix.
          type = types.enum [ "lan" ];
          default = "lan";
          description = "Who can open it.";
        };
        # Submodules: what people chose replaces such a part as a whole; see egress.nix.
        egress = {
          internet = mkOption {
            default = { };
            description = "Which websites it can reach.";
            type = types.submodule {
              options = {
                inherit reason;
                mode = mkOption {
                  type = types.enum [
                    "none"
                    "listed"
                    "open"
                  ];
                  default = "none";
                };
                names = mkOption {
                  type = types.listOf website;
                  default = [ ];
                  example = [ "example.com" ];
                  description = "For `listed`, with everything below them.";
                };
              };
            };
          };
          lan = mkOption {
            default = { };
            description = "Other devices at home, not the box itself.";
            type = types.submodule {
              options = {
                inherit reason;
                mode = mkOption {
                  type = types.enum [
                    "none"
                    "listed"
                    "all"
                  ];
                  default = "none";
                };
                devices = mkOption {
                  default = [ ];
                  description = "For `listed`.";
                  type = types.listOf (
                    types.submodule {
                      options = {
                        id = mkOption {
                          type = address;
                          example = "192.168.1.20";
                        };
                        name = mkOption {
                          type = text 60;
                          default = "";
                        };
                      };
                    }
                  );
                };
              };
            };
          };
          apps = mkOption {
            # Also one that is gone: an update that drops an app must not break boxes where another one may use it.
            type = named (lib.all (id: builtins.match "[a-z0-9]+" id != null)) (
              types.submodule { options = { inherit reason; }; }
            );
            default = { };
            example = {
              jackett.reason = "To search with it.";
            };
            description = "Other apps by the name that this one calls them: http://jackett. A person says which app of the box that is.";
          };
        };
      };
    };

  # The newest version of the manifest that this erf knows.
  newest = 1;
  about.options.manifestVersion = mkOption {
    type = types.enum (lib.range 1 newest);
    description = "The version of the manifest that the file is written in.";
  };

  # What the types above can't say, with what is wrong as the name.
  rulesOf =
    {
      ports,
      secrets,
      inputs,
      settings,
      signIn,
      public,
      account,
      ...
    }:
    let
      isRightDefault =
        {
          kind,
          options,
          default,
          ...
        }:
        default == null
        || {
          secret = false;
          text = true;
          choice = options ? ${default};
          choices = lib.all (one: options ? ${one}) (lib.splitString " " default);
          yes-no = default == "true" || default == "false";
        }
        .${kind};
      runsSomewhere = one: one == null || (one.command == [ ]) == (one.part == null);
      hasOptions = { kind, options, ... }: (options != { }) == (kind == "choice" || kind == "choices");
    in
    {
      "it has an input with the name of a secret" = lib.intersectAttrs secrets inputs == { };
      "it has a setting with the name of a secret or an input" =
        lib.intersectAttrs settings (secrets // inputs) == { };
      "an input has a default that it can't have" = lib.all isRightDefault (lib.attrValues inputs);
      "an input to choose has no options, or another one has them" = lib.all hasOptions (
        lib.attrValues inputs
      );
      "account.password is not a password under [secrets]" =
        account == null || lib.hasPrefix "\${password:" (secrets.${account.password} or "");
      "account.key is not under [secrets]" =
        account == null || account.key == null || secrets ? ${account.key};
      "account has a command without a part, or a part without a command" = runsSomewhere account;
      "signIn has a command without a part, or a part without a command" = runsSomewhere signIn;
      "it has no [ports.web], the page that Open uses" = ports ? web;
      "ports.web is not tcp" = ports.web.protocol or "tcp" == "tcp";
      "signIn has neither callbacks nor a door" =
        signIn == null || signIn.callbacks != [ ] || signIn.door;
      "signIn has a header or open paths, but no door" =
        signIn == null || signIn.door || (signIn.header == null && signIn.open == [ ]);
      "public.except has a path that is not under one of public.paths" =
        public == null
        || lib.all (
          closed: lib.any (open: lib.hasSuffix "/" open && lib.hasPrefix open closed) public.paths
        ) public.except;
      "it has a port twice" = lib.allUnique (
        lib.mapAttrsToList (_: { port, protocol, ... }: "${toString port}/${protocol}") ports
      );
    };

  # 0.1.0 has `format = 1` instead, from before the manifest had a version. What is no list or text there stays as it is,
  # for the types above to refuse. It didn't look at the protocol of a port, nor at the box's own ones, which never worked:
  # without those here, or they would stop the update.
  upgraded =
    old:
    let
      isTexts = value: lib.isList value && lib.all lib.isString value;
      asSet = value: if isTexts value then lib.genAttrs value (_: { }) else value;
      more = old.ports or [ ];
    in
    if old.format or null != 1 || old ? manifestVersion then
      old
    else
      removeAttrs old [
        "format"
        "port"
        "path"
        "hostNetwork"
      ]
      // {
        manifestVersion = 1;
        version = "0-1";
        ports =
          if lib.isList more && lib.all lib.isInt more then
            lib.listToAttrs (
              lib.concatMap
                (
                  protocol:
                  map (port: {
                    name = "${protocol}-${toString port}";
                    value = { inherit port protocol; };
                  }) (lib.subtractLists boxPorts.${protocol} more)
                )
                [
                  "tcp"
                  "udp"
                ]
            )
            // {
              web = lib.filterAttrs (_: value: value != null) {
                port = old.port or null;
                path = old.path or null;
              };
            }
          else
            more;
      }
      // lib.optionalAttrs (old.hostNetwork or false != false) {
        hostNetwork = if old.hostNetwork == true then { } else old.hostNetwork;
      }
      // lib.optionalAttrs (old ? devices) { devices = asSet old.devices; }
      // lib.optionalAttrs (lib.isAttrs (old.secrets or null)) {
        secrets = lib.mapAttrs (
          _: form: if form == "hex" || form == "base64" then "\${${form}:32}" else form
        ) old.secrets;
      }
      // lib.optionalAttrs (lib.isAttrs (old.egress or null) && old.egress ? apps) {
        egress = old.egress // {
          apps = asSet old.egress.apps;
        };
      };

  schemaOf =
    type:
    if type ? max && type.name != "positiveInt" then
      {
        type = "string";
        pattern = "^[^${oddCharacters}]${if type.name == "str" then "*" else "+"}$";
        maxLength = type.max;
      }
    else
      {
        str.type = "string";
        bool.type = "boolean";
        int.type = "integer";
        intBetween = {
          type = "integer";
          minimum = uids.min;
          maximum = uids.max;
        };
        positiveInt = {
          type = "integer";
          minimum = 1;
          maximum = type.max;
        };
        unsignedInt16 = {
          type = "integer";
          minimum = 0;
          maximum = 65535;
        };
        enum.enum = type.functor.payload.values;
        # No null in TOML: the field is just not there.
        nullOr = schemaOf type.nestedTypes.elemType;
        listOf = {
          type = "array";
          items = schemaOf type.nestedTypes.elemType;
        };
        attrsOf = {
          type = "object";
          additionalProperties = schemaOf type.nestedTypes.elemType;
        };
        submodule = objectOf (type.getSubOptions [ ]);
      }
      .${type.name} or {
        type = "string";
        # Fails for a type that is not in this list.
        pattern = "^(${type.functor.payload.pattern})$";
      };
  objectOf =
    set:
    let
      options = removeAttrs set [ "_module" ];
    in
    {
      type = "object";
      additionalProperties = false;
      required = lib.attrNames (
        lib.filterAttrs (_: field: lib.isOption field && !(field ? default)) options
      );
      properties = lib.mapAttrs (
        _: field:
        if lib.isOption field then
          schemaOf field.type // lib.optionalAttrs (field ? description) { inherit (field) description; }
        else
          objectOf field
      ) options;
    };
in
{
  inherit
    boxPorts
    signInDoor
    appNetwork
    inAppNetwork
    fields
    newest
    upgraded
    ;

  # What the file says, without the fields it leaves out. Fails for one that is not entirely as above.
  read =
    file:
    let
      content = {
        _file = toString file;
        config = upgraded (lib.importTOML file);
      };
      checked =
        modules: removeAttrs (lib.evalModules { modules = modules ++ [ content ]; }).config [ "_module" ];
      # In another version, other fields are to be expected.
      isKnown = checked [
        about
        { _module.check = false; }
      ];
      app = checked [
        fields
        about
      ];
      broken = lib.attrNames (lib.filterAttrs (_: isRight: !isRight) (rulesOf app));
    in
    builtins.deepSeq [
      isKnown
      app
      (lib.throwIf (broken != [ ]) "${toString file}: ${lib.concatStringsSep "; " broken}" null)
    ] (removeAttrs content.config [ "manifestVersion" ]);

  # For editors, as JSON Schema.
  schema =
    lib.recursiveUpdate
      (objectOf
        (lib.evalModules {
          modules = [
            fields
            about
          ];
        }).options
      )
      {
        "$schema" = "http://json-schema.org/draft-07/schema#";
        title = "app.toml, an app for erf";
        properties.ports.required = [ "web" ];
      };
}
