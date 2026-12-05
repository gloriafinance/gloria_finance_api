import { ChurchController } from "./Church.controller"
import { ChurchDepartmentController } from "./ChurchDepartment.controller"
import { DevotionalCommunityController } from "./DevotionalCommunity.controller"
import { DevotionalController } from "./Devotional.controller"
import { IntegrationsController } from "./Integrations.controller"
import { MemberController } from "./Member.controller"
import { MemberProfileController } from "./MemberProfile.controller"
import { MinisterController } from "./Minister.controller"
import { PublicMemberRegistrationController } from "./PublicMemberRegistration.controller"

export const churchControllers = () => [
  ChurchController,
  ChurchDepartmentController,
  IntegrationsController,
  MinisterController,
  MemberController,
  MemberProfileController,
  DevotionalController,
  DevotionalCommunityController,
  PublicMemberRegistrationController,
]
