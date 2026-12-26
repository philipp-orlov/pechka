interface User {
  id: number;
  email?: string;
}

function domain(user: User): string {
  return user.email.split("@")[1];
}

domain({ id: "7" });
