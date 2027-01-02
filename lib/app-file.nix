# app.toml, the manifest of an app: its fields, which are also the options of erf.apps.<id>, and which version of the
# manifest this is. After a change here, make the newest apps/manifest-*.schema.json again; checks/35-own-apps-eval.sh says how.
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
  # their containers think it is, one that is for examples and leads nowhere. See egress.nix and packages/server/oauth.ts.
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

  # A set with only names that fit `pattern`, and not `except`.
  named =
    names@{
      pattern,
      except ? "",
    }:
    type:
    types.addCheck (types.attrsOf type) (
      value:
      lib.isAttrs value
      && lib.all (name: builtins.match pattern name != null && builtins.match except name == null) (
        lib.attrNames value
      )
    )
    // {
      inherit names;
      # Nix makes the type of an option with submodules again, and would leave out the check.
      substSubModules = modules: named names (type.substSubModules modules);
    };
  words.pattern = "[a-z][a-z0-9-]*";
  # They end up in restic's patterns, and in tags that are separated by commas. packages/common/app-file.ts also refuses `..`, and one
  # inside another.
  plainPaths.pattern = "[A-Za-z0-9._ -]+(/[A-Za-z0-9._ -]+)*";
  # They are also in the environment of what starts the app, for some of which that would mean something.
  secretNames = {
    pattern = "[A-Za-z_][A-Za-z0-9_]*";
    except = "(LD|BASH|GLIBC|DOCKER|COMPOSE|ERF)_.*|ENV|HOME|IFS|PATH|PS4|SHELLOPTS|BASHOPTS|APP_URL|PUBLIC_URL|SIGN_IN_.*|ACCOUNT_.*";
  };
  # Nor one of the variables of erf-up in modules/realms.nix.
  inputNames = secretNames // {
    pattern = "[A-Z_][A-Z0-9_]*";
  };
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
              { name, config, ... }:
              {
                options = {
                  port = mkOption {
                    type = types.port;
                    description = "The port in compose.yml. The box may give another.";
                  };
                  inside = mkOption {
                    type = types.listOf types.port;
                    default = [ config.port ];
                    defaultText = "the same";
                    example = [
                      80
                      8123
                    ];
                    description = "Which port that is in a virtual machine. For its page it can be more than one, for a system that is not always on the same: the box takes the one that answers.";
                  };
                  protocol = mkOption {
                    type = types.enum [
                      "tcp"
                      "udp"
                    ];
                    default = "tcp";
                  };
                  type = mkOption {
                    type = types.nullOr (
                      types.enum [
                        "web"
                        "api"
                        "dns"
                      ]
                    );
                    default = if name == "web" then "web" else null;
                    defaultText = "web for a port with that name";
                    description = "web: the app's page, which Open uses and other apps find on port 80; one at most. api: for programs, over http. dns: where it answers lookups, over both UDP and TCP, so without `protocol`; people can let it do that for the home, on port 53, and until then nobody gets there. Without it: anything else, such as a game. Since manifestVersion 2.";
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
                    default = if config.type == "web" then "/" else null;
                    defaultText = "/ for a page";
                    description = "The page that opens first, if it has pages.";
                  };
                };
              }
            )
          );
          description = "Every port that compose.yml may publish, by a name. One called web is the app's page by itself. An app without a page has at least one, each with a `name`: people get its address to copy.";
        };
        links = {
          website = link "The maker's website.";
          docs = link "The maker's explanation of how to use it.";
          source = link "Where its code is.";
          releases = link "Where the maker says what is new.";
          compose = link "The maker's own Compose file.";
        };
        runtime = mkOption {
          type = types.enum [
            "compose"
            "vm"
          ];
          default = "compose";
          description = "What runs it: containers, with a compose.yml next to this file, or a virtual machine, with `vm` here and no compose.yml. The second only for apps of the catalog. Since manifestVersion 2.";
        };
        vm = mkOption {
          default = null;
          description = "The virtual machine: a whole system, that updates itself. It has an address of its own at home, and reaches what `egress` says, as any app.";
          type = types.nullOr (
            types.submodule {
              options = {
                cpus = mkOption {
                  type = types.ints.positive // {
                    max = 16;
                  };
                  description = "How many processors it sees.";
                };
                memory = mkOption {
                  type = types.strMatching "[1-9][0-9]{0,4}[MG]";
                  example = "2G";
                  description = "What the machine gets. The limit of the app follows from it.";
                };
                disk = mkOption {
                  type = types.strMatching "[1-9][0-9]{0,3}G";
                  example = "32G";
                  description = "As large as its disk can become; it takes what is in it. More in a later version makes it larger, less does nothing.";
                };
                image = {
                  url = mkOption {
                    type = types.strMatching "https://${domain}(/[!-~]*)?";
                    example = "https://example.org/system-1.0.qcow2.xz";
                    description = "Its disk for the first start, as qcow2 in xz. It has to start with UEFI, without Secure Boot.";
                  };
                  sha256 = mkOption {
                    type = types.strMatching "[0-9a-f]{64}";
                    description = "Of that file.";
                  };
                };
              };
            }
          );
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
          type = named { pattern = "/dev/[A-Za-z0-9/_:-]+"; } (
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
        mdns = {
          query = mkOption {
            type = types.bool;
            default = false;
            description = "It can look for devices at home over mDNS, such as Chromecasts. Only for an app with `hostNetwork` and for a virtual machine, as all of `mdns`: for others it does nothing. Since manifestVersion 4.";
          };
          respond = mkOption {
            type = types.bool;
            default = false;
            description = "Devices at home can find it over mDNS, and with that it picks a name there that ends in .local. It can then also look for them, as it has to ask whether that name is free.";
          };
          inherit reason;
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
                  type = named { pattern = "[A-Za-z0-9._:/+-]+"; } (textLine 60);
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
          https = mkOption {
            type = types.nullOr (types.submodule { options = { inherit reason; }; });
            default = null;
            description = "When it is there, the app only works at an https address: a box without one doesn't install it, and Open goes there. Not for an app of which only a part needs that; say so in its description. Since manifestVersion 2.";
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
                many = mkOption {
                  type = types.bool;
                  default = false;
                  description = "People can put any number of shared folders in it, each under a name that the app doesn't have there, as `media/Holidays`, beside its own files. Or one in its place, as with any folder. Since manifestVersion 3.";
                };
                inherit reason;
              };
            }
          );
          default = { };
          description = "Folders in the app's data that are not like the rest of it, which counts as data.";
        };
        # The rest is only for people to choose; see modules/apps.nix.
        ingress = {
          from = mkOption {
            type = types.enum [
              "apps"
              "lan"
            ];
            default = "lan";
            description = "Who can open it, until people choose something else. lan: devices at home. apps: only other apps that people let use it, for one without a sign-in. The second since manifestVersion 2.";
          };
          ports = mkOption {
            type = named words (
              types.enum [
                "apps"
                "lan"
              ]
            );
            default = { };
            example = {
              telemetry = "apps";
            };
            description = "The same for a port that differs, by its name. Not for its page, which is as `from` says. Since manifestVersion 2.";
          };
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
            type = named { pattern = "[a-z0-9]+"; } (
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

  about.options.manifestVersion = mkOption {
    # As NEWEST in packages/common/app-file.ts.
    type = types.enum [
      1
      2
      3
      4
    ];
    description = "The version of the manifest that the file is written in.";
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
        }
        // lib.optionalAttrs (type ? names) {
          propertyNames = {
            pattern = "^(${type.names.pattern})$";
          }
          // lib.optionalAttrs (type.names ? except) { not.pattern = "^(${type.names.except})$"; };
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
    ;

  # What the file of a published app says, without the fields it leaves out. Fails for one with a field that is not as above;
  # checks/35-app-file.ts looks at the rest.
  read =
    file:
    let
      content = lib.importTOML file;
      app = lib.evalModules {
        modules = [
          fields
          about
          {
            _file = toString file;
            config = content;
          }
        ];
      };
    in
    builtins.deepSeq (removeAttrs app.config [ "_module" ]) (removeAttrs content [ "manifestVersion" ]);

  # For packages/common/app-file.ts and editors, as JSON Schema.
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
      };
}
