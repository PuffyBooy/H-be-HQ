// Ein Fehler, dessen Text so in der Oberfläche angezeigt werden darf.
export class Hinweis extends Error {
  constructor(text, status = 400) {
    super(text);
    this.status = status;
  }
}
