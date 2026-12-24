{
  inputs.erf.url = "github:elsmr/erf";
  outputs = inputs: inputs.erf.lib.box inputs;
}
