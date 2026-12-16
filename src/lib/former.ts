/** Copies settings remembered under the app's former name. Runs before anything reads them. */
if (typeof localStorage !== "undefined") {
  for (const name of ["zoom", "lastRepo", "drafts"]) {
    const old = localStorage.getItem(`visor.${name}`);
    if (old !== null && localStorage.getItem(`gitmur.${name}`) === null) localStorage.setItem(`gitmur.${name}`, old);
  }
}

export {};
