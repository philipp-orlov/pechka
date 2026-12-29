export class Basket {
  items = new Map<string, number>();
  add(name: string, price: number) {
    if (price < 0) throw new RangeError("price is negative");
    this.items.set(name, price);
  }
  get total() {
    return [...this.items.values()].reduce((a, b) => a + b, 0);
  }
}
