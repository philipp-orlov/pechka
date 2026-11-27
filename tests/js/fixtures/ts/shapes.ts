export interface Shape { area(): number }
export type Kind = 'circle' | 'square';
export enum Color { Red = 1, Green, Blue }
export class Circle implements Shape {
    constructor(private readonly r: number) {}
    area(): number { return Math.round(Math.PI * this.r * this.r); }
}
export const describe = <T extends Shape>(s: T): string => `${s.constructor.name}:${s.area()}`;
