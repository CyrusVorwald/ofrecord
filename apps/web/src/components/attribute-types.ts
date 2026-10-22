import type { AttributeTypeName } from "@ofrecord/schemas/lists";
import {
  CalendarIcon,
  CircleDollarSignIcon,
  ClockIcon,
  HashIcon,
  Link2Icon,
  ListIcon,
  type LucideIcon,
  MailIcon,
  MapPinIcon,
  PhoneIcon,
  SquareCheckIcon,
  StarIcon,
  TagsIcon,
  TypeIcon,
  UserIcon,
} from "lucide-react";

/** Each attribute type's icon, as a records table's header and the attributes list show it. */
export const typeIcons: Record<AttributeTypeName, LucideIcon> = {
  text: TypeIcon,
  email: MailIcon,
  phone: PhoneIcon,
  number: HashIcon,
  rating: StarIcon,
  currency: CircleDollarSignIcon,
  date: CalendarIcon,
  timestamp: ClockIcon,
  checkbox: SquareCheckIcon,
  select: ListIcon,
  multi_select: TagsIcon,
  location: MapPinIcon,
  record_reference: Link2Icon,
  actor_reference: UserIcon,
};

/** What a value of each type holds, in one line, as the type picker says it under its name. */
export const typeLines: Record<AttributeTypeName, string> = {
  text: "Words, on one line or several",
  email: "An email address",
  phone: "A phone number",
  number: "A number",
  rating: "A score from 1 up to a maximum",
  currency: "An amount in one currency",
  date: "A day",
  timestamp: "A day and a time",
  checkbox: "Yes or no",
  select: "One option from a list",
  multi_select: "Any options from a list",
  location: "A postal address",
  record_reference: "A link to a record of an object",
  actor_reference: "A member of the organization",
};
