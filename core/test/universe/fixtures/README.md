# Universe source fixtures

These are small excerpts of real provider answers. Tests use them without a network. Rows that a test changes are named synthetic in that test.

## `gaia-dr3.csv`

- Source: Gaia DR3, `gaiadr3.gaia_source`, reference epoch J2016.0, through the Gaia archive mirror of AIP (`https://gaia.aip.de/tap/sync`).
- Retrieved for #524. The full answers are in the repository history at commit `8f112bb6e6be9f813174efb47d706a8601930d04`, in `catalogs/sources/gaia-524-v1`.
- Rows: Barnard's Star and Proxima from `golden.csv`, and 13 rows from `sample.csv` (SHA-256 `0f84776580e9f7b4c4142d7f619cf389198f0229f20f9b8aa1ccb6cb186d9d77`).
- The values are unchanged. Columns that the import does not ask for are left out. `teff_gspphot` was not in that query and is therefore empty.
- Attribution: ESA Gaia mission, Gaia DPAC, Gaia Collaboration, Vallenari et al. (2023), A&A 674, A1. Public use is not reviewed.
