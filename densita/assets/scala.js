"use strict";

const densityColors = ["#eef4ea", "#d3ead5", "#abd9c3", "#83c7b2", "#62b5a5", "#48a19a",
  "#328b90", "#277686", "#245e79", "#29476d", "#303760", "#362657", "#542453", "#741d43"];
const densityLimits = [0, 1, 10, 100, 250, 500, 1000, 1500, 2000, 5000, 7500, 10000, 15000, 20000];
const densityLabels = ["0", "<10", "10+", "100+", "250+", "500+", "1k+", "1,5k+", "2k+", "5k+", "7,5k+", "10k+", "15k+", "20k+"];

function densityBand(value) {
  if (value === 0) return 0;
  let band = 1;
  while (band < densityLimits.length - 1 && value >= densityLimits[band + 1]) band++;
  return band;
}
