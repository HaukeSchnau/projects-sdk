export interface CardProps {
  readonly title: string;
}

export const Card = ({ title }: CardProps) => <article>{title}</article>;
