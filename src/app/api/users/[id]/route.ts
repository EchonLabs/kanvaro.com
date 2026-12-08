import { NextRequest, NextResponse } from 'next/server';
import connectDB from '@/lib/db-config';
import { authenticateUser } from '@/lib/auth-utils';
import { User } from '@/models/User';
import { PermissionService } from '@/lib/permissions/permission-service';
import { Permission } from '@/lib/permissions/permission-definitions';

export async function GET(
  req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await connectDB();

    const authResult = await authenticateUser();
    if ('error' in authResult) {
      return NextResponse.json(
        { error: authResult.error },
        { status: authResult.status }
      );
    }

    const userId = params.id;

    // F31: people who manage the team also need to look up someone who was
    // deactivated (members are deactivated, not deleted). They get inactive
    // users too, with their status; everyone else sees active users only.
    const canReadTeam = await PermissionService.hasPermission(authResult.user.id, Permission.TEAM_READ);
    const user = await User.findOne({
      _id: userId,
      organization: authResult.user.organization,
      ...(canReadTeam ? {} : { isActive: true })
    })
    .select(canReadTeam ? '_id firstName lastName email role avatar isActive' : '_id firstName lastName email role avatar')
    .lean();

    if (!user) {
      return NextResponse.json(
        { error: 'User not found' },
        { status: 404 }
      );
    }

    return NextResponse.json(user);
  } catch (error) {
    console.error('Error fetching user:', error);
    return NextResponse.json(
      { error: 'Failed to fetch user' },
      { status: 500 }
    );
  }
}
