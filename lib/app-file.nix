# app.toml, the file that describes an app: its fields, which are also the options of erf.apps.<id>, and which version of
# the format this is. After a change here, make apps/app-1.schema.json again; checks/35-own-apps-eval.sh says how.
{ lib }:
let
  inherit (lib) mkOption types;
  size = types.strMatching "[0-9]+[KMGT%]";
  website = types.strMatching "([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]";
  address = types.strMatching "((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])";

  fields =
    { config, ... }:
    {
      options = {
        name = mkOption {
          type = types.str;
          description = "What people call it.";
        };
        description = mkOption {
          type = types.str;
          default = "";
          description = "One line under its name.";
        };
        port = mkOption {
          type = types.port;
          description = "Where its web page answers.";
        };
        path = mkOption {
          # It follows the port in an address, where anything but a slash could make it another host.
          type = types.strMatching "/[!-~]*";
          default = "/";
          description = "The page that opens first.";
        };
        uid = mkOption {
          type = types.int;
          default = 30000 + config.port;
          defaultText = "30000 + port";
          description = "Its user on the box. Never changes: the app's files belong to it. An own app needs one, from 50000 to 59999.";
        };
        ports = mkOption {
          type = types.listOf types.port;
          default = [ ];
          description = "Other ports that compose.yml may publish.";
        };
        devices = mkOption {
          type = types.listOf (types.strMatching "/dev/[A-Za-z0-9/_:-]+");
          default = [ ];
          example = [ "/dev/dri" ];
          description = "Devices that compose.yml may ask for; left out on a box that doesn't have them.";
        };
        hostNetwork = mkOption {
          type = types.bool;
          default = false;
          description = "May use the box's network directly (network_mode: host), for discovery at home.";
        };
        startTimeout = mkOption {
          type = types.ints.positive;
          default = 180;
          description = "Seconds until every part of the app must be healthy.";
        };
        secrets = mkOption {
          type = types.attrsOf (
            types.enum [
              "hex"
              "base64"
            ]
          );
          default = { };
          description = "Generated once per box, 32 bytes each; compose.yml uses them as \${NAME}.";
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
        folders = mkOption {
          type = types.attrsOf (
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
                  type = types.nullOr types.str;
                  default = null;
                  example = "Photos and videos";
                  description = "What it is, for the box's people.";
                };
              };
            }
          );
          default = { };
          description = "Folders in the app's data that are not like the rest of it, which counts as data.";
        };
        ingress.from = mkOption {
          # "private" takes a VPN and "public" a tunnel, which erf does not have yet.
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
                          type = types.str;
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
            type = types.listOf (types.strMatching "[a-z0-9]+");
            default = [ ];
            description = "Other apps on the box, each on the port it answers on.";
          };
        };
      };
    };

  format.options.format = mkOption {
    type = types.enum [ 1 ];
    description = "The version of this format that the file is written in.";
  };

  schemaOf =
    type:
    {
      str.type = "string";
      bool.type = "boolean";
      int.type = "integer";
      positiveInt = {
        type = "integer";
        minimum = 1;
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
  inherit fields;

  # What the file says, without the fields it leaves out. Fails for one that is not entirely as above.
  read =
    file:
    let
      content = {
        _file = toString file;
        config = lib.importTOML file;
      };
      checked =
        modules: removeAttrs (lib.evalModules { modules = modules ++ [ content ]; }).config [ "_module" ];
      # In another format, other fields are to be expected.
      isKnown = checked [
        format
        { _module.check = false; }
      ];
    in
    builtins.deepSeq [
      isKnown
      (checked [
        fields
        format
      ])
    ] (removeAttrs content.config [ "format" ]);

  # For editors, as JSON Schema.
  schema = {
    "$schema" = "http://json-schema.org/draft-07/schema#";
    title = "app.toml, an app for erf";
  }
  //
    objectOf
      (lib.evalModules {
        modules = [
          fields
          format
        ];
      }).options;
}
